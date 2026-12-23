import { execFileSync } from 'node:child_process';
import { globSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { piPath } from './pi-reply.mts';
import { digest } from './state.mts';
import { bounded, claudeLinks, records, requireData, scanLines } from './transcripts.mts';

export type RequestPane = {
  pane_id: string; agent?: string; tokens?: Record<string, string>;
  agent_session?: { agent: string; kind: string; source: string; value: string };
};
export type Request = [string, string];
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

function pi(path: string, _?: string, history?: Request[]): Request {
  const entries = records(bounded(path, 'recent-lines'));
  let next = entries.at(-1)?.id;
  let current: Request | undefined;
  for (const { id, parentId, type, message } of entries.reverse()) {
    if (!id || id !== next || type === 'session') break;
    next = parentId;
    if (type !== 'message') continue;
    const { role, stopReason, content } = message;
    if (!current && role === 'assistant' && stopReason !== 'toolUse' && stopReason !== 'error') break;
    if (role !== 'user') continue;
    const request: Request = [id, inputText(content)];
    if (!history) return request;
    if (!current) current = request;
    else history.push(request);
  }
  requireData(current);
  return current;
}

function inputText(content: unknown, codex = false): string {
  if (typeof content === 'string') return content;
  requireData(Array.isArray(content));
  const parts = content.filter(p => p.type === 'text' || (codex && p.type === 'Text'));
  requireData(parts.every(p => typeof p.text === 'string'));
  return parts.map(p => p.text).join('\n');
}

function claudeFile(id: string, path?: string) {
  const root = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  return path ?? join(root, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'), id + '.jsonl');
}

const isClaudeRow = (r: Record<string, any>) =>
  ['user', 'assistant', 'attachment', 'progress', 'system'].includes(r.type) &&
  (r.uuid || r.type === 'user' || r.type === 'assistant');
const isClaudeUserInput = (r: Record<string, any>) => r.type === 'user' &&
  !(Array.isArray(r.message.content) && r.message.content.some((p: { type: string }) => p.type === 'tool_result'));
const isClaudeHuman = (r: Record<string, any>) => r.message.role === 'user' && !r.isMeta && !r.isCompactSummary &&
  !r.isVisibleInTranscriptOnly && !r.isSynthetic && !r.isTranscriptOnly && !r.sourceToolAssistantUUID && !r.toolUseResult &&
  (r.origin === undefined || r.origin?.kind === 'human') && (r.turnOrigin === undefined || r.turnOrigin === 'human');
const isClaudeHumanQueued = (r: Record<string, any>) =>
  r.type === 'attachment' && r.attachment?.type === 'queued_command' &&
  !r.isMeta && !r.isCompactSummary && !r.isVisibleInTranscriptOnly && !r.isSynthetic &&
  !r.isTranscriptOnly && !r.sourceToolAssistantUUID && !r.toolUseResult &&
  !r.attachment.isMeta && !r.attachment.isSynthetic &&
  (r.origin === undefined || r.origin?.kind === 'human') &&
  (r.turnOrigin === undefined || r.turnOrigin === 'human') &&
  (r.attachment.origin === undefined || r.attachment.origin?.kind === 'human') &&
  (r.attachment.commandMode === undefined || r.attachment.commandMode === 'prompt');
function queuedPromptText(r: Record<string, any>): string | undefined {
  const prompt = r.attachment?.prompt;
  if (typeof prompt === 'string') return prompt;
  if (Array.isArray(prompt)) {
    try { return inputText(prompt); } catch { return undefined; }
  }
  return undefined;
}
// Claude starts a new physical chain at compaction. Never infer a link from
// file order: the preceding record may belong to a different branch.
function claudeParent(r: Record<string, any>) {
  return r.parentUuid === null && r.type === 'system' && r.subtype === 'compact_boundary' &&
    typeof r.logicalParentUuid === 'string' ? r.logicalParentUuid : r.parentUuid;
}

function claudeHistory(r: Record<string, any>): Request | undefined {
  if (isClaudeUserInput(r) && isClaudeHuman(r)) return [r.uuid, inputText(r.message.content)];
  if (isClaudeHumanQueued(r)) {
    const prompt = queuedPromptText(r);
    if (prompt !== undefined) return ['', prompt]; // Revocation only; never a grant source.
  }
}

function claude(id: string, path?: string, history?: Request[], revocations?: string[]): Request {
  const file = claudeFile(id, path);
  const rows = records(bounded(file, 'recent-lines')).filter(isClaudeRow);
  const start = rows.findLastIndex(isClaudeUserInput);
  requireData(start >= 0);
  const input = rows[start];
  const links = claudeLinks(input.parentUuid);
  let lastAssistantWasTool: boolean | undefined;
  for (const r of rows.slice(start)) {
    requireData(r.sessionId === id && !r.isSidechain && !r.agentId);
    links.append(r);
    if (r.type === 'assistant') {
      if (r.isApiErrorMessage) continue;
      const { role, stop_reason, content } = r.message;
      requireData(role === 'assistant' && (!stop_reason || stop_reason === 'tool_use'));
      lastAssistantWasTool = stop_reason === 'tool_use' || Array.isArray(content) && content.some(p => p.type === 'tool_use');
    } else if (r.type === 'user') {
      if (r === input) requireData(isClaudeHuman(r));
      else requireData(r.message.role === 'user' && !r.isMeta && !r.isCompactSummary && !r.isSynthetic &&
        !r.isVisibleInTranscriptOnly && !r.isTranscriptOnly &&
        r.message.content.every((p: { type: string }) => p.type === 'tool_result'));
    } else if (revocations && r !== input && isClaudeHumanQueued(r)) {
      const prompt = queuedPromptText(r);
      if (prompt !== undefined) revocations.push(prompt);
    }
  }
  requireData(lastAssistantWasTool !== false);
  let ancestor = input.parentUuid;
  if (history) for (let i = start - 1; ancestor && i >= 0; i--) {
    const r = rows[i];
    if (r.uuid !== ancestor) continue;
    if (r.sessionId !== id || r.isSidechain || r.agentId) break;
    ancestor = claudeParent(r);
    const entry = claudeHistory(r);
    if (entry) history.push(entry);
  }
  return [input.uuid, inputText(input.message.content)];
}

function codexFile(id: string, path?: string) {
  if (path) return path;
  // Resumed threads can predate this invocation. Match the exact session,
  // never the most recent file or the first of several possible rollouts.
  const cwd = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');
  const files = globSync('*/*/*/rollout-*-' + id + '.jsonl', { cwd });
  requireData(files.length === 1);
  return join(cwd, files[0]);
}

// Both the tail and full scan must attribute legacy and current Codex events
// to the right turn. Only a user event in the bound thread is evidence.
function codexHistory(id: string) {
  let turn: string | undefined;
  return ({ type, payload: p }: Record<string, any>): Request | undefined => {
    if (type !== 'event_msg') return;
    if (p.type === 'task_started') {
      turn = typeof p.turn_id === 'string' && (p.thread_id === undefined || p.thread_id === id)
        ? p.turn_id : undefined;
      return;
    }
    if (['task_complete', 'turn_complete', 'task_aborted', 'turn_aborted'].includes(p.type)) {
      turn = undefined;
      return;
    }
    if (!turn || (p.thread_id !== undefined && p.thread_id !== id) ||
        (p.turn_id !== undefined && p.turn_id !== turn)) return;
    if (p.type === 'user_message' && typeof p.message === 'string') return [turn, p.message];
    if (p.type === 'item_completed' && p.thread_id === id && p.item?.type === 'UserMessage')
      return [turn, inputText(p.item.content, true)];
  };
}

function codex(id: string, path?: string, history?: Request[]): Request {
  path = codexFile(id, path);
  const [meta, ...rows] = records(bounded(path, 'header-and-tail'));
  requireData(meta.type === 'session_meta' && meta.payload.id === id && !rows.some(r => r.type === 'session_meta'));
  const start = rows.findLastIndex(r => r.type === 'event_msg' && r.payload.type === 'task_started');
  requireData(start >= 0);
  const { turn_id: turn, thread_id: thread } = rows[start].payload;
  requireData(typeof turn === 'string' && turn && (thread === undefined || thread === id));
  let input: string | undefined, legacy: string | undefined;
  for (const { type, payload: p } of rows.slice(start + 1)) {
    if (type === 'turn_context') requireData(p.turn_id === turn);
    if (type === 'response_item' && p.role === 'assistant') requireData(p.phase !== 'final_answer');
    if (type !== 'event_msg') continue;
    requireData(!['turn_aborted', 'task_aborted', 'task_complete', 'turn_complete'].includes(p.type));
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
  if (history) {
    const read = codexHistory(id);
    for (const row of rows.slice(0, start)) {
      const entry = read(row);
      if (entry) history.push(entry);
    }
    history.reverse();
  }
  return [turn, text];
}

function agyFile(id: string, path?: string) {
  const brain = realpathSync(join(homedir(), '.gemini/antigravity-cli/brain'));
  const file = join(brain, id, '.system_generated/logs/transcript_full.jsonl');
  if (path) requireData(path === file || path === file.replace(/_full\.jsonl$/, '.jsonl'));
  return file;
}

function agy(id: string, path?: string, history?: Request[]): Request {
  const file = agyFile(id, path);
  const steps = records(bounded(file, 'recent-lines'));
  const start = steps.findLastIndex(r => r.type === 'USER_INPUT');
  const input = steps[start];
  requireData(input?.source === 'USER_EXPLICIT' && input.status === 'DONE' && typeof input.content === 'string');
  let activeFrom = start;
  for (let i = start + 1; i < steps.length; i++) {
    if (steps[i].type === 'SYSTEM_MESSAGE' && steps[i].source === 'SYSTEM' && steps[i].status === 'DONE') activeFrom = i;
  }
  for (const [i, step] of steps.entries()) {
    requireData(Number.isSafeInteger(step.step_index) && step.step_index >= 0 &&
      (!i || step.step_index >= steps[i - 1].step_index));
    if (i <= start) continue;
    requireData(!['CANCELLED', 'CANCELED'].includes(step.status) &&
      (i <= activeFrom || !(step.type === 'PLANNER_RESPONSE' && step.status === 'DONE' && !step.tool_calls?.length)));
  }
  if (history) for (let i = start - 1; i >= 0; i--) {
    const step = steps[i];
    if (step.type !== 'USER_INPUT' || step.source !== 'USER_EXPLICIT') continue;
    try { history.push(agyRequest(step)); } catch { continue; }
  }
  return agyRequest(input);
}

function agyRequest(input: { step_index: number; content: string }): Request {
  const match = /^<USER_REQUEST>\n([\s\S]*?)\n<\/USER_REQUEST>([\s\S]*)$/.exec(input.content);
  requireData(match && (!match[2] || match[2].startsWith('\n<ADDITIONAL_METADATA>\n')) &&
    !/<\/?ADDITIONAL_METADATA>/.test(match[1]) && !/<\/?USER_REQUEST>/.test(match[1] + match[2]));
  return [String(input.step_index), match[1]];
}

function opencode(id: string, _?: string, history?: Request[]): Request {
  const raw = execFileSync('opencode', ['export', id, '--pure'], {
    // A single JSON document, not JSONL: retain the full history, with a
    // separate memory bound. A truncated export is never authorizing evidence.
    timeout: 15000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8',
  });
  const { info, messages } = JSON.parse(raw);
  requireData(info.id === id && Array.isArray(messages));
  const start = messages.findLastIndex(m => m.info.role === 'user');
  requireData(start >= 0);
  const user = messages[start].info;
  for (const { info: m, parts } of messages.slice(start)) {
    requireData(m.sessionID === id && m.id && Array.isArray(parts) &&
      parts.every(p => p.sessionID === id && p.messageID === m.id));
    if (m === user) continue;
    requireData(m.role === 'assistant' && m.parentID === user.id && m.error?.name !== 'MessageAbortedError');
    requireData(m.error || m.finish === 'tool-calls' || (!m.finish && !m.time?.completed && m === messages.at(-1).info));
  }
  const text = (parts: { synthetic?: boolean; ignored?: boolean }[]) =>
    inputText(parts.filter(p => !p.synthetic && !p.ignored));
  if (history) for (let i = start - 1; i >= 0; i--) {
    const { info: m, parts } = messages[i];
    if (m.sessionID !== id) break;
    if (m.role === 'user') history.push([m.id, text(parts)]);
  }
  return [user.id, text(messages[start].parts)];
}

const readers: Record<string, (id: string, path?: string, history?: Request[], revocations?: string[]) => Request> =
  { pi, claude, codex, opencode, agy };
export const nativeTargets = new Set(Object.keys(readers).filter(kind => kind !== 'pi'));

type HistoryStatus = 'valid' | 'revoked' | 'unconfirmed';

export function grantEvent([turn, text]: Request, source: string, kind: string): HistoryStatus | undefined {
  if (text.trim() === 'hd revoke --kind ' + kind) return 'revoked';
  if (turn && digest(JSON.stringify([turn, text])) === source) return 'valid';
}

// Fall back to the complete log only when recent history cannot prove the
// grant. Linked formats inherit their parent's decision, not a sibling's.
// Keep only the decision per node; linear logs need just the latest decision.
export function verifyGrantHistory(p: RequestPane, source: string, kind: string): HistoryStatus {
  try {
    const { agent, id, path } = sessionBinding(p);
    let status: HistoryStatus = 'unconfirmed';
    const observe = (entry?: Request) => {
      if (entry) status = grantEvent(entry, source, kind) ?? status;
    };
    if (agent === 'pi' || agent === 'claude') {
      const decisions = new Map<string, HistoryStatus>();
      const pi = agent === 'pi';
      scanLines(pi ? id : claudeFile(id, path), line => {
        const r = JSON.parse(line);
        if (!pi && (!isClaudeRow(r) || r.sessionId !== id || r.isSidechain || r.agentId)) return;
        const key = pi ? r.id : r.uuid;
        if (typeof key !== 'string' || !key || (pi && r.type === 'session')) return;
        const parent = pi ? r.parentId : claudeParent(r);
        status = decisions.get(parent) ?? 'unconfirmed';
        if (!pi) observe(claudeHistory(r));
        else if (r.type === 'message' && r.message?.role === 'user') observe([key, inputText(r.message.content)]);
        decisions.set(key, status);
      });
    } else if (agent === 'codex') {
      const read = codexHistory(id);
      let first = true;
      scanLines(codexFile(id, path), line => {
        const r = JSON.parse(line);
        if (first) {
          first = false;
          requireData(r.type === 'session_meta' && r.payload?.id === id);
          return;
        }
        requireData(r.type !== 'session_meta');
        observe(read(r));
      });
    } else if (agent === 'agy') {
      let prev = -1;
      scanLines(agyFile(id, path), line => {
        const step = JSON.parse(line);
        requireData(Number.isSafeInteger(step.step_index) && step.step_index >= 0 && step.step_index >= prev);
        prev = step.step_index;
        if (step.type !== 'USER_INPUT' || step.source !== 'USER_EXPLICIT') return;
        try { observe(agyRequest(step)); } catch { /* not a complete user request */ }
      });
    }
    return status;
  } catch {
    return 'unconfirmed';
  }
}

// History is newest-first and only verifies an already attested source.
// A gap or the bounded transcript cutoff cannot establish an older grant.
export function parentRequest(p: RequestPane, history?: Request[], revocations?: string[]): Request {
  try {
    const { agent, id, path } = sessionBinding(p);
    const [turn, text] = readers[agent](id, path, history, revocations);
    requireData(typeof turn === 'string' && turn.trim() && typeof text === 'string' && text.trim());
    return [turn, text];
  } catch {
    throw Error('user_request_unconfirmed');
  }
}
