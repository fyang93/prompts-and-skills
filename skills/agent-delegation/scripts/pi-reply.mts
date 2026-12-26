// A receipt identifies one appended Pi turn. Never open history to hunt for a matching answer.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const maxRecord = 16 * 1024 * 1024;
const maxReply = 8 * 1024 * 1024;
const metadata = new Set(['usage', 'model_change', 'thinking_level_change', 'custom', 'session_info', 'label', 'compaction']);
// Interactive Pi trims the submitted input. Never normalize internal whitespace or the answer.
export const promptHash = (text: string) => createHash('sha256').update(text.trim()).digest('hex').slice(0, 24);

// Only a terminal failure validated against the entire turn permits cleanup without proof.
export class PiReplyError extends Error {
  readonly failedEnd?: number;
  constructor(reason: string, failedEnd?: number) {
    super(reason);
    this.failedEnd = failedEnd;
  }
}

function requireTurn(ok: unknown): asserts ok {
  if (!ok) throw new Error('pi_turn_unconfirmed');
}

export function piSize(path: string) {
  const file = lstatSync(path, { throwIfNoEntry: false });
  requireTurn(!file || file.isFile());
  return file?.size ?? 0;
}

export function piAnchor(path: string, prompt: string, expectedSize?: number): string {
  const size = piSize(path);
  requireTurn(expectedSize === undefined || expectedSize === size);
  return `p${size}-${promptHash(prompt)}`;
}

export function piPath(session: { kind: string; source: string; value: string }): string {
  const path = session.value;
  if (session.kind !== 'path' || session.source !== 'herdr:pi' || !isAbsolute(path) || !path.endsWith('.jsonl')) {
    throw new Error('pi_session_required');
  }
  return path;
}

function matches(content: unknown, expected: string) {
  const text = typeof content === 'string' ? content :
    Array.isArray(content) && content.length === 1 && content[0].type === 'text' && content[0].text;
  return typeof text === 'string' && promptHash(text) === expected;
}

// Pin the end before reading. Bound each JSON record, not the sum of all
// images and tool results. Never read through into the next request.
function* records(fd: number, start: number, end: number) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let parts: Buffer[] = [], bytes = 0;
  while (start < end) {
    const chunk = Buffer.allocUnsafe(Math.min(65536, end - start));
    const count = readSync(fd, chunk, 0, chunk.length, start);
    requireTurn(count > 0);
    start += count;
    for (let pos = 0; pos < count;) {
      const nl = chunk.subarray(0, count).indexOf(10, pos);
      const part = chunk.subarray(pos, nl < 0 ? count : nl);
      bytes += part.length;
      if (bytes > maxRecord) throw new PiReplyError('pi_record_too_large');
      if (nl < 0) {
        parts.push(part);
        break;
      }
      const line = parts.length ? Buffer.concat([...parts, part], bytes) : part;
      parts = [];
      bytes = 0;
      yield JSON.parse(decoder.decode(line));
      pos = nl + 1;
    }
  }
  requireTurn(bytes === 0);
}

function snapshot(path: string, anchor: string) {
  const [start, expected] = anchor.slice(1).split('-');
  const offset = Number(start);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = fstatSync(fd);
    requireTurn(before.isFile() && Number.isSafeInteger(offset) && offset >= 0 && before.size >= offset);
    if (offset > 0) {
      const boundary = Buffer.alloc(1);
      requireTurn(readSync(fd, boundary, 0, 1, offset - 1) === 1 && boundary[0] === 10);
    }
    return {
      fd, expected, end: before.size, rows: records(fd, offset, before.size),
      verify() {
        const after = lstatSync(path);
        requireTurn(after.dev === before.dev && after.ino === before.ino && after.size === before.size &&
          after.mtimeMs === before.mtimeMs && after.ctimeMs === before.ctimeMs);
      },
    };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

// Pin a boundary for explicit close only. Matching the prompt does not prove failure.
export async function failedTurnEnd(path: string, anchor: string, requirePrompt = false, steers: string[] = []) {
  if (!requirePrompt && !steers.length && anchor.startsWith('p0-') && !lstatSync(path, { throwIfNoEntry: false })) return 0;
  const turn = snapshot(path, anchor);
  try {
    const prompts = [turn.expected, ...steers];
    let index = 0;
    for (const { message } of turn.rows) {
      if (message?.role === 'user') requireTurn(matches(message.content, prompts[index++]));
    }
    requireTurn(index === prompts.length || (!requirePrompt && !steers.length && !index));
    turn.verify();
    return turn.end;
  } finally { closeSync(turn.fd); }
}

function answer(rows: Iterable<any>, expected: string, steers: string[], model?: string, followUp = false) {
  let directed = 0;
  let started = false, previous: string | undefined;
  let result: string | { failure: string } | undefined;
  let retry: string | undefined;
  let currentModel: string | undefined;
  for (const row of rows) {
    const { type, id, parentId, message, targetId, replacement, provider, modelId } = row;
    if (type === 'model_change') currentModel = provider + '/' + modelId;
    if (!started && type === 'session') continue;
    requireTurn(typeof id === 'string' && id && (!started || (parentId === previous && id !== previous)));
    previous = id;
    // Pi removes a failed attempt before retrying. Only that exact tombstone
    // can clear the error; never accept arbitrary edits to the conversation.
    if (retry) {
      requireTurn(type === 'context_edit' && targetId === retry && replacement === null);
      retry = undefined;
      continue;
    }
    if (metadata.has(type)) continue;
    if (type === 'custom_message') throw new PiReplyError('pi_custom_message');
    requireTurn(type === 'message');
    const { role, content, stopReason } = message;
    // A steer can arrive after a provisional stop. Only a subsequently
    // verified answer can satisfy the updated request.
    if (started && role === 'user') {
      requireTurn(typeof result !== 'object' && matches(content, steers[directed++]));
      result = undefined;
      continue;
    }
    requireTurn(result === undefined);
    if (!started && role === 'system') continue;
    if (!started) {
      requireTurn(role === 'user');
      requireTurn(matches(content, expected));
      started = true;
      continue;
    }
    if (role === 'toolResult') continue;
    if (role === 'system' && content === '' &&
      (Array.isArray(message.toolsAdded) || Array.isArray(message.toolsRemoved))) continue;
    requireTurn(role === 'assistant');
    if (model) requireTurn(message.provider + '/' + message.model === model);
    if (stopReason === 'toolUse') continue;
    if (stopReason === 'error') {
      retry = id;
      continue;
    }
    if (stopReason === 'aborted') {
      result = { failure: 'pi_turn_aborted' };
      continue;
    }
    if (stopReason === 'length') throw new PiReplyError('pi_turn_truncated');
    requireTurn(stopReason === 'stop' && Array.isArray(content));
    requireTurn(content.every(p => p.type === 'thinking' || (p.type === 'text' && typeof p.text === 'string')));
    result = content.filter(p => p.type === 'text').map(p => p.text).join('');
    if (Buffer.byteLength(result) > maxReply) throw new PiReplyError('pi_reply_too_large');
  }
  requireTurn(directed === steers.length);
  if (retry) return { failure: 'pi_turn_error' };
  if (typeof result === 'object') return result;
  requireTurn(result && result.trim());
  if (followUp && model && currentModel !== undefined && currentModel !== model) throw Error('model_changed');
  return result;
}

export async function piReply(path: string, anchor: string, recheck: (end: number) => Promise<unknown>,
  model?: string, followUp = false, steers: string[] = []): Promise<string> {
  const turn = snapshot(path, anchor);
  try {
    const result = answer(turn.rows, turn.expected, steers, model, followUp);
    await recheck(turn.end);
    turn.verify();
    if (typeof result !== 'string') throw new PiReplyError(result.failure, turn.end);
    return result;
  } finally { closeSync(turn.fd); }
}
