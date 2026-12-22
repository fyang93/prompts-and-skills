import { execFileSync } from 'node:child_process';
import { globSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { piPath } from './pi-reply.mts';
import { bounded, claudeLinks, records, requireData } from './transcripts.mts';

export type RequestPane = {
  pane_id: string; agent?: string; tokens?: Record<string, string>;
  agent_session?: { agent: string; kind: string; source: string; value: string };
};
type Request = [string, string];
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// Validate the hook binding independently of transcript availability. A pane
// label, model or process name alone never identifies the initiating harness.
export function sessionBinding(p: RequestPane): { agent: string; id: string; path?: string } {
  const s = p.agent_session;
  requireData(typeof p.pane_id === 'string' && p.pane_id.trim() && s && typeof s.agent === 'string' &&
    typeof s.value === 'string' && s.value && (p.agent === undefined || p.agent === s.agent));
  const { agent, kind, value } = s;
  if (agent === 'pi') {
    if (s.source === 'tern:pi' && p.pane_id.startsWith('tern:') && kind === 'path' &&
        isAbsolute(value) && value.endsWith('.jsonl')) return { agent, id: value };
    return { agent, id: piPath(s) };
  }
  requireData(s.source === 'herdr:' + (agent === 'agy' ? 'antigravity_cli' : agent));
  if (agent === 'opencode') {
    requireData(kind === 'id' && /^ses_[\w-]+$/.test(value));
    return { agent, id: value };
  }
  requireData(Object.hasOwn(readers, agent));
  if (kind === 'id') {
    requireData(uuid.test(value));
    return { agent, id: value };
  }
  requireData(kind === 'path' && isAbsolute(value) && resolve(value) === value);
  const id = agent === 'agy'
    ? value.match(/\/brain\/([^/]+)\/\.system_generated\/logs\/transcript(?:_full)?\.jsonl$/)?.[1]
    : agent === 'codex' ? basename(value).match(/^rollout-.*-([\da-f-]{36})\.jsonl$/i)?.[1]
    : basename(value, '.jsonl');
  requireData(value.endsWith('.jsonl') && id && uuid.test(id));
  return { agent, id, path: value };
}

export function parentKind(p: RequestPane): string {
  return sessionBinding(p).agent;
}

function pi(path: string): Request {
  const entries = records(bounded(path, 'recent-lines'));
  let next = entries.at(-1)?.id;
  for (const { id, parentId, type, message } of entries.reverse()) {
    if (!id || id !== next || type === 'session') break;
    next = parentId;
    if (type !== 'message') {
      if (type === 'compaction') break;
      continue;
    }
    const { role, stopReason, content } = message;
    if (role === 'assistant' && stopReason !== 'toolUse') break;
    if (role !== 'user') continue;
    return [id, inputText(content)];
  }
  throw Error('user_request_unconfirmed');
}

function inputText(content: unknown, codex = false): string {
  if (typeof content === 'string') return content;
  requireData(Array.isArray(content));
  const parts = content.filter(p => p.type === 'text' || (codex && p.type === 'Text'));
  requireData(parts.every(p => typeof p.text === 'string'));
  return parts.map(p => p.text).join('\n');
}

function claude(id: string, path?: string): Request {
  const root = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  const file = path ?? join(root, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'), id + '.jsonl');
  const rows = records(bounded(file, 'recent-lines')).filter(r =>
    ['user', 'assistant', 'attachment', 'progress', 'system'].includes(r.type) &&
    (r.uuid || r.type === 'user' || r.type === 'assistant'));
  const start = rows.findLastIndex(r => r.type === 'user' &&
    !(Array.isArray(r.message.content) && r.message.content.some((p: { type: string }) => p.type === 'tool_result')));
  requireData(start >= 0);
  const input = rows[start];
  const links = claudeLinks(input.parentUuid);
  let lastAssistantWasTool: boolean | undefined;
  for (const r of rows.slice(start)) {
    requireData(r.sessionId === id && !r.isSidechain && !r.isApiErrorMessage && !r.agentId &&
      r.subtype !== 'compact_boundary');
    links.append(r);
    if (r.type === 'assistant') {
      const { role, stop_reason, content } = r.message;
      requireData(role === 'assistant' && (!stop_reason || stop_reason === 'tool_use'));
      lastAssistantWasTool = stop_reason === 'tool_use' || Array.isArray(content) && content.some(p => p.type === 'tool_use');
    } else if (r.type === 'user') {
      requireData(r.message.role === 'user' && !r.isMeta && !r.isCompactSummary &&
        !r.isVisibleInTranscriptOnly && !r.isSynthetic && !r.isTranscriptOnly);
      if (r === input) requireData(!r.sourceToolAssistantUUID && !r.toolUseResult &&
        (r.origin === undefined || r.origin?.kind === 'human') &&
        (r.turnOrigin === undefined || r.turnOrigin === 'human'));
      else requireData(r.message.content.every((p: { type: string }) => p.type === 'tool_result'));
    }
  }
  requireData(lastAssistantWasTool !== false);
  return [input.uuid, inputText(input.message.content)];
}

function codex(id: string, path?: string): Request {
  if (!path) {
    // Resumed threads can predate this invocation. Match the exact session,
    // never the most recent file or the first of several possible rollouts.
    const cwd = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');
    const files = globSync('*/*/*/rollout-*-' + id + '.jsonl', { cwd });
    requireData(files.length === 1);
    path = join(cwd, files[0]);
  }
  const [meta, ...rows] = records(bounded(path, 'header-and-tail'));
  requireData(meta.type === 'session_meta' && meta.payload.id === id && !rows.some(r => r.type === 'session_meta'));
  const start = rows.findLastIndex(r => r.type === 'event_msg' && r.payload.type === 'task_started');
  requireData(start >= 0);
  const turn = rows[start].payload.turn_id;
  let input: string | undefined, legacy: string | undefined;
  for (const { type, payload: p } of rows.slice(start + 1)) {
    if (type === 'turn_context') requireData(p.turn_id === turn);
    if (type === 'response_item' && p.role === 'assistant') requireData(p.phase !== 'final_answer');
    if (type !== 'event_msg') continue;
    requireData(!['error', 'turn_aborted', 'task_aborted', 'task_complete', 'turn_complete'].includes(p.type));
    if (p.turn_id !== undefined) requireData(p.turn_id === turn);
    if (p.thread_id !== undefined) requireData(p.thread_id === id);
    if (p.type === 'item_completed') {
      requireData(p.turn_id === turn && p.thread_id === id);
      if (p.item.type === 'UserMessage') {
        requireData(input === undefined);
        input = inputText(p.item.content, true);
      }
      requireData(p.item.type !== 'AgentMessage' || p.item.phase !== 'final_answer');
    } else if (p.type === 'user_message') {
      requireData(legacy === undefined && typeof p.message === 'string');
      legacy = p.message;
    } else if (p.type === 'agent_message') requireData(p.phase !== 'final_answer');
  }
  // Some versions emit both forms. response_item also contains injected
  // context with role=user; it is not evidence of a user submission.
  requireData(input === undefined || legacy === undefined || input === legacy);
  const text = input ?? legacy;
  requireData(text);
  return [turn, text];
}

function agy(id: string, path?: string): Request {
  const brain = realpathSync(join(homedir(), '.gemini/antigravity-cli/brain'));
  const file = join(brain, id, '.system_generated/logs/transcript_full.jsonl');
  if (path) requireData(path === file || path === file.replace(/_full\.jsonl$/, '.jsonl'));
  const steps = records(bounded(file, 'recent-lines'));
  const start = steps.findLastIndex(r => r.type === 'USER_INPUT');
  const input = steps[start];
  requireData(input?.source === 'USER_EXPLICIT' && input.status === 'DONE' && typeof input.content === 'string');
  for (const [i, step] of steps.entries()) {
    requireData(Number.isSafeInteger(step.step_index) && step.step_index >= 0 &&
      (!i || step.step_index >= steps[i - 1].step_index));
    if (i <= start) continue;
    requireData(!['ERROR', 'FAILED', 'CANCELLED', 'CANCELED'].includes(step.status) &&
      !(step.type === 'PLANNER_RESPONSE' && step.status === 'DONE' && !step.tool_calls?.length));
  }
  const match = /^<USER_REQUEST>\n([\s\S]*?)\n<\/USER_REQUEST>([\s\S]*)$/.exec(input.content);
  requireData(match && (!match[2] || match[2].startsWith('\n<ADDITIONAL_METADATA>\n')) &&
    !/<\/?ADDITIONAL_METADATA>/.test(match[1]) && !/<\/?USER_REQUEST>/.test(match[1] + match[2]));
  return [String(input.step_index), match[1]];
}

function opencode(id: string): Request {
  const raw = execFileSync('opencode', ['export', id, '--pure'], {
    timeout: 15000, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8',
  });
  const { info, messages } = JSON.parse(raw);
  requireData(info.id === id && Array.isArray(messages));
  const start = messages.findLastIndex(m => m.info.role === 'user');
  requireData(start >= 0);
  const user = messages[start].info;
  for (const { info: m, parts } of messages.slice(start)) {
    requireData(m.sessionID === id && m.id && !m.error && Array.isArray(parts) &&
      parts.every(p => p.sessionID === id && p.messageID === m.id));
    if (m === user) continue;
    requireData(m.role === 'assistant' && m.parentID === user.id &&
      (m.finish === 'tool-calls' || (!m.finish && !m.time?.completed && m === messages.at(-1).info)));
  }
  const parts = messages[start].parts.filter((p: { synthetic?: boolean; ignored?: boolean }) => !p.synthetic && !p.ignored);
  return [user.id, inputText(parts)];
}

const readers: Record<string, (id: string, path?: string) => Request> = { pi, claude, codex, opencode, agy };
export const nativeTargets = new Set(Object.keys(readers).filter(kind => kind !== 'pi'));

export function parentRequest(p: RequestPane): Request {
  try {
    const { agent, id, path } = sessionBinding(p);
    const [turn, text] = readers[agent](id, path);
    requireData(typeof turn === 'string' && turn.trim() && typeof text === 'string' && text.trim());
    return [turn, text];
  } catch {
    throw Error('user_request_unconfirmed');
  }
}
