// A receipt identifies one appended Pi turn. Never open history to hunt for a matching answer.
import { createHash } from 'node:crypto';
import { closeSync, constants, createReadStream, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { isAbsolute } from 'node:path';

const maxTurn = 8 * 1024 * 1024;
const metadata = new Set(['usage', 'model_change', 'thinking_level_change', 'custom', 'session_info', 'label', 'compaction']);
// Interactive Pi trims the submitted input. Never normalize internal whitespace or the answer.
const promptHash = (text: string) => createHash('sha256').update(text.trim()).digest('hex').slice(0, 24);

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

// Pin a boundary for explicit close only. Matching the prompt does not prove failure.
export async function failedTurnEnd(path: string, anchor: string, requirePrompt = false) {
  const [start, expected] = anchor.slice(1).split('-');
  const before = lstatSync(path, { throwIfNoEntry: false });
  if (!before && start === '0' && !requirePrompt) return 0;
  requireTurn(before && before.isFile() && before.size >= Number(start));
  let seen = false;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const input = createReadStream(path, { fd, start: Number(start) });
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      // A malformed record cannot produce a reply. Continue looking for
      // evidence of takeover even after a damaged or incomplete line.
      let record;
      try { record = JSON.parse(line); } catch { continue; }
      const message = record?.message;
      if (message?.role !== 'user') continue;
      requireTurn(!seen && matches(message.content, expected));
      seen = true;
    }
  } finally {
    input.destroy();
  }
  requireTurn(!requirePrompt || seen);
  const after = lstatSync(path);
  requireTurn(before.ino === after.ino && before.size === after.size && before.ctimeMs === after.ctimeMs);
  return after.size;
}

function answer(data: Buffer, expected: string, model?: string, followUp = false) {
  requireTurn(data.at(-1) === 10);
  const records = new TextDecoder('utf-8', { fatal: true }).decode(data).slice(0, -1).split('\n');
  let started = false, previous: string | undefined;
  let result: string | { failure: string } | undefined;
  let retry: string | undefined;
  let currentModel: string | undefined;
  for (const line of records) {
    const { type, id, parentId, message, targetId, replacement, provider, modelId } = JSON.parse(line);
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
    requireTurn(type === 'message' && result === undefined);
    const { role, content, stopReason } = message;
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
  }
  if (retry) return { failure: 'pi_turn_error' };
  if (typeof result === 'object') return result;
  requireTurn(result && result.trim());
  if (followUp && model && currentModel !== undefined && currentModel !== model) throw Error('model_changed');
  return result;
}

export async function piReply(path: string, anchor: string, recheck: (end: number) => Promise<unknown>, model?: string, followUp = false): Promise<string> {
  // Offset and request hash are covered by the already verified receipt.
  const [start, expected] = anchor.slice(1).split('-');
  const offset = Number(start);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = fstatSync(fd);
    const length = before.size - offset;
    requireTurn(before.isFile() && Number.isSafeInteger(offset) && offset >= 0 && length > 0);
    if (length > maxTurn) throw new PiReplyError('pi_turn_too_large');
    if (offset > 0) {
      const boundary = Buffer.alloc(1);
      requireTurn(readSync(fd, boundary, 0, 1, offset - 1) === 1 && boundary[0] === 10);
    }
    const bytes = Buffer.allocUnsafe(length);
    requireTurn(readSync(fd, bytes, 0, length, offset) === length);
    const result = answer(bytes, expected, model, followUp);
    await recheck(before.size);
    const after = lstatSync(path);
    requireTurn(after.dev === before.dev && after.ino === before.ino && after.size === before.size &&
      after.mtimeMs === before.mtimeMs && after.ctimeMs === before.ctimeMs);
    if (typeof result !== 'string') throw new PiReplyError(result.failure, before.size);
    return result;
  } finally {
    closeSync(fd);
  }
}
