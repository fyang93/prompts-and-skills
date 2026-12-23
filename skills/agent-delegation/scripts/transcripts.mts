// Verify the initial delegated turn of a fresh, identified interactive session.
// Never select the newest session, search transcripts for prompts or read a terminal.
import { resolve, sep } from 'node:path';
import { digest } from './state.mts';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';

export function requireData(ok: unknown): asserts ok {
  if (!ok) throw new Error('session_unconfirmed');
}

export function bounded(path: string, scope: 'full' | 'recent-lines' | 'header-and-tail' = 'full') {
  requireData(realpathSync(path) === path);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const a = fstatSync(fd);
    const limit = 8 * 1024 * 1024;
    requireData(a.isFile() && a.size > 0 && (a.size <= limit || scope !== 'full'));
    // Include the preceding byte to distinguish a record boundary from a partial line.
    const offset = Math.max(0, a.size - limit - 1);
    const bytes = Buffer.alloc(a.size - offset);
    requireData(readSync(fd, bytes, 0, bytes.length, offset) === bytes.length);
    // A long Codex thread still needs its immutable session header. Read
    // both ranges on the same descriptor under the same change check.
    let header: Buffer | undefined;
    if (a.size > limit && scope === 'header-and-tail') {
      const head = Buffer.alloc(limit);
      requireData(readSync(fd, head, 0, limit, 0) === limit);
      const newline = head.indexOf(10);
      requireData(newline > 0);
      header = head.subarray(0, newline + 1);
    }
    const b = lstatSync(path);
    requireData(a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.ctimeMs === b.ctimeMs && a.mtimeMs === b.mtimeMs);
    // Only parent request evidence can use a suffix. Discard a partial first
    // record before UTF-8 decoding; native answers always require a full file.
    const start = a.size > limit ? bytes.indexOf(10) + 1 : 0;
    requireData(a.size <= limit || start > 0);
    const tail = bytes.subarray(start);
    return new TextDecoder('utf8', { fatal: true }).decode(header ? Buffer.concat([header, tail]) : tail);
  } finally { closeSync(fd); }
}

export function scanLines(path: string, onLine: (line: string) => void) {
  requireData(realpathSync(path) === path);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const a = fstatSync(fd);
    requireData(a.isFile() && a.size > 0);
    const chunk = Buffer.allocUnsafe(64 * 1024);
    const decoder = new TextDecoder('utf8', { fatal: true });
    let position = 0;
    // Accumulate slices and join once per line. Rebuilding the complete
    // prefix for each 64 KiB chunk makes large tool results quadratic.
    const parts: Buffer[] = [];
    while (position < a.size) {
      const want = Math.min(chunk.length, a.size - position);
      const n = readSync(fd, chunk, 0, want, position);
      requireData(n > 0);
      position += n;
      const data = chunk.subarray(0, n);
      let start = 0;
      let nl: number;
      while ((nl = data.indexOf(10, start)) !== -1) {
        const end = data.subarray(start, nl);
        onLine(decoder.decode(parts.length ? Buffer.concat([...parts, end]) : end));
        parts.length = 0;
        start = nl + 1;
      }
      if (start < n) parts.push(Buffer.from(data.subarray(start)));
    }
    requireData(!parts.length);
    const b = lstatSync(path);
    requireData(a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.ctimeMs === b.ctimeMs && a.mtimeMs === b.mtimeMs);
  } finally { closeSync(fd); }
}

export function records(raw: string) {
  requireData(raw.endsWith('\n'));
  return raw.slice(0, -1).split('\n').map(line => JSON.parse(line));
}

function text(parts: { type: string; text?: string }[]) {
  requireData(Array.isArray(parts));
  const chunks = parts.filter(p => p.type === 'text' || p.type === 'Text');
  requireData(chunks.every(p => typeof p.text === 'string'));
  const result = chunks.map(p => p.text).join('');
  requireData(result.trim());
  return result;
}

type Task = string | { hash: string; length: number };
function matches(input: string, expected: Task) {
  return typeof expected === 'string' ? input === expected :
    typeof input === 'string' && input.length === expected.length && digest(input) === expected.hash;
}

// The parent and reply readers must recognize the same tool-result siblings.
export function claudeLinks(previous: string | null = null) {
  const pendingTools = new Map<string, string>();
  const seen = new Set<string>();
  function append(r: { uuid: string; type: string; parentUuid: string | null;
    sourceToolAssistantUUID?: string; message?: { content?: unknown } }) {
    requireData(typeof r.uuid === 'string' && r.uuid && !seen.has(r.uuid));
    seen.add(r.uuid);
    // Parallel results may be siblings: each references its own tool call
    // rather than the last JSONL row. Never accept an arbitrary branch.
    const results = r.type === 'user' && Array.isArray(r.message?.content)
      ? r.message.content.filter((p: { type: string }) => p.type === 'tool_result') : [];
    if (r.parentUuid !== previous) {
      requireData(results.length && r.sourceToolAssistantUUID === r.parentUuid &&
        results.every((p: { tool_use_id: string }) => pendingTools.get(p.tool_use_id) === r.parentUuid));
    }
    for (const p of results) {
      if (r.sourceToolAssistantUUID !== undefined) requireData(pendingTools.get(p.tool_use_id) === r.sourceToolAssistantUUID);
      requireData(pendingTools.delete(p.tool_use_id));
    }
    previous = r.uuid;
    if (r.type === 'assistant' && Array.isArray(r.message?.content)) {
      for (const p of r.message.content) if (p.type === 'tool_use') {
        requireData(typeof p.id === 'string' && p.id && !pendingTools.has(p.id));
        pendingTools.set(p.id, r.uuid);
      }
    }
  }
  return { append, settled: () => !pendingTools.size };
}

export function claude(raw: string, id: string, task: Task) {
  let started = false;
  const links = claudeLinks();
  let finalId: string | undefined;
  const parts: { type: string; text: string }[] = [];
  for (const r of records(raw)) {
    if (!['user', 'assistant', 'attachment', 'progress', 'system'].includes(r.type)) continue;
    if (!r.uuid && r.type !== 'user' && r.type !== 'assistant') continue;
    // Claude records the shell's current directory after each tool call.
    // Bind the first request to the exact project and allow later cd within it.
    const root = process.cwd();
    requireData(r.sessionId === id && !r.isSidechain && (r.cwd === root ||
      started && typeof r.cwd === 'string' && resolve(r.cwd) === r.cwd && r.cwd.startsWith(root + sep)));
    links.append(r);
    if (r.isApiErrorMessage) {
      requireData(started && r.type === 'assistant');
      if (r.apiErrorStatus === 401) throw new Error('claude_auth_failed');
      if (r.apiErrorStatus === 429) throw new Error('claude_rate_limited');
      throw new Error('session_unconfirmed');
    }
    if (r.type === 'user') {
      const body = r.message.content;
      if (parts.length && (typeof body === 'string' || Array.isArray(body) && body.some(p => p.type === 'text'))) break;
      if (!started) {
        requireData(matches(Array.isArray(body) && body.length === 1 ? text(body) : body, task));
        started = true;
      } else requireData(!parts.length && Array.isArray(body) && body.every(p => p.type === 'tool_result'));
    } else if (r.type === 'assistant') {
      const { role, id: messageId, content, stop_reason } = r.message;
      requireData(started && role === 'assistant');
      if (stop_reason !== 'end_turn') {
        requireData(!parts.length && (!stop_reason || stop_reason === 'tool_use'));
        continue;
      }
      requireData(links.settled());
      // Claude may persist thinking and text as distinct rows of one final message.
      if (parts.length) requireData(typeof finalId === 'string' && finalId && messageId === finalId);
      requireData(Array.isArray(content) && content.length &&
        content.every(p => ['thinking', 'redacted_thinking', 'text'].includes(p.type)));
      finalId = messageId;
      parts.push(...content);
    }
  }
  return text(parts);
}

export function codex(raw: string, id: string, task: Task, model?: string) {
  const [meta, ...rows] = records(raw);
  requireData(meta.type === 'session_meta' && meta.payload.id === id && meta.payload.cwd === process.cwd());
  let turn = '', input = false, context = false, result = '';
  for (const { type, payload: p } of rows) {
    if (type === 'turn_context') {
      requireData(turn && p.turn_id === turn && p.cwd === process.cwd() && (!model || p.model === model));
      context = true;
    }
    requireData(type !== 'session_meta');
    if (type !== 'event_msg') continue;
    requireData(!['error', 'turn_aborted', 'task_aborted'].includes(p.type));
    if (p.type === 'task_started') {
      requireData(!turn && typeof p.turn_id === 'string' && p.turn_id);
      turn = p.turn_id;
    } else if (p.type === 'item_completed') {
      requireData(turn && p.thread_id === id && p.turn_id === turn);
      if (p.item.type === 'UserMessage') {
        requireData(!input && p.item.content.length === 1 && matches(text(p.item.content), task));
        input = true;
      } else if (p.item.type === 'AgentMessage' && p.item.phase === 'final_answer') {
        requireData(input && !result);
        result = text(p.item.content);
      }
    } else if (p.type === 'task_complete') {
      requireData(context && result && p.turn_id === turn && p.last_agent_message === result);
      return result;
    }
  }
  throw Error('session_unconfirmed');
}

export function opencode(raw: string, id: string, task: Task, model?: string) {
  // OpenCode stores sessions in SQLite. Use its own export rather than depending on the DB schema.
  const { info, messages: all } = JSON.parse(raw);
  const next = all.findIndex((m: { info: { role: string } }, i: number) => i > 0 && m.info.role === 'user');
  const messages = next < 0 ? all : all.slice(0, next);
  requireData(info.id === id && info.directory === process.cwd() && messages.length >= 2);
  const user = messages[0].info;
  for (const [index, { info: m, parts }] of messages.entries()) {
    requireData(m.sessionID === id && m.id && !m.error &&
      Array.isArray(parts) && parts.every(p => p.sessionID === id && p.messageID === m.id));
    if (!index) {
      requireData(m.role === 'user' && parts.length === 1 && matches(text(parts), task));
      if (model && m.model) requireData(m.model.providerID + '/' + m.model.modelID === model);
    } else {
      requireData(m.role === 'assistant' && m.parentID === user.id && m.time?.completed &&
        (!model || m.providerID + '/' + m.modelID === model));
      requireData(m.finish === (index === messages.length - 1 ? 'stop' : 'tool-calls'));
    }
  }
  return text(messages.at(-1).parts);
}

export function agy(raw: string, task: Task, model?: string) {
  const all = records(raw);
  const first = all.findIndex(s => s.type === 'USER_INPUT');
  const next = all.findIndex((s, i) => i > first && s.type === 'USER_INPUT');
  const steps = next < 0 ? all : all.slice(0, next);
  requireData(steps.every((step, i) => Number.isSafeInteger(step.step_index) &&
    (!i || step.step_index >= steps[i - 1].step_index)));
  const inputs = steps.filter(s => s.type === 'USER_INPUT');
  const input = inputs[0];
  requireData(inputs.length === 1 && input.status === 'DONE' && input.source === 'USER_EXPLICIT');
  // agy 1.6 wraps the literal request before adding clock and model metadata.
  const prefix = '<USER_REQUEST>\n';
  const body = input.content.slice(prefix.length, prefix.length + task.length);
  requireData(matches(body, task));
  const request = prefix + body + '\n</USER_REQUEST>';
  requireData(typeof input.content === 'string' && input.content.startsWith(request));
  const suffix = input.content.slice(request.length);
  requireData((!suffix || suffix.startsWith('\n<ADDITIONAL_METADATA>\n')) && !/<\/?USER_REQUEST>/.test(suffix));
  const last = steps.at(-1);
  requireData(last.step_index > input.step_index && (!model || last.model === model) &&
    last.type === 'PLANNER_RESPONSE' && last.source === 'MODEL' && last.status === 'DONE' &&
    typeof last.content === 'string' && last.content.trim());
  return last.content as string;
}
