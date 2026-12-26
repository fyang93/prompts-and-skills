import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agy, claude, codex, opencode } from '../../../skills/agent-delegation/scripts/transcripts.mts';
import { agyFailure } from '../../../skills/agent-delegation/scripts/failures.mts';

const cwd = process.cwd(), id = 'session';
const rows = (...items: object[]) => items.map(x => JSON.stringify(x) + '\n').join('');
const quota = 'insufficient_quota';

test('Claude: only a current, linked terminal API message can refuse the turn; bare 429 is not quota', () => {
  const meta = { sessionId: id, cwd };
  const user = { ...meta, type: 'user', uuid: 'u', parentUuid: null, message: { content: quota } };
  const failed = { ...meta, type: 'assistant', uuid: 'a', parentUuid: 'u', message: { role: 'assistant' },
    isApiErrorMessage: true, apiErrorStatus: 429, error: 'rate_limit' };
  const turn = (...items: object[]) => claude(rows(user, ...items), id, quota);
  assert.throws(() => turn(failed), /rate_limited/);
  assert.throws(() => turn({ ...failed, apiErrorType: quota }), /quota_exhausted/);
  assert.throws(() => turn({ ...failed, parentUuid: 'wrong' }), /session_unconfirmed/);
  assert.throws(() => turn({ ...failed, apiErrorIsTransient: true }), /session_unconfirmed/);
  assert.throws(() => turn(failed, { ...user, uuid: 'next', parentUuid: 'a' }), /session_unconfirmed/);
  assert.equal(turn({ ...failed, isApiErrorMessage: false, message: { role: 'assistant', stop_reason: 'end_turn',
    content: [{ type: 'text', text: quota }] } }), quota);
});

test('Codex: bind terminal task_complete.error to this turn, model, user and thread', () => {
  const event = (payload: object) => ({ type: 'event_msg', payload });
  const context = { type: 'turn_context', payload: { cwd, turn_id: 'turn', model: 'm' } };
  const start = [{ type: 'session_meta', payload: { id, cwd } }, event({ type: 'task_started', turn_id: 'turn' }), context,
    event({ type: 'item_completed', thread_id: id, turn_id: 'turn',
      item: { type: 'UserMessage', content: [{ type: 'Text', text: 'review' }] } })];
  const finish = { type: 'task_complete', turn_id: 'turn', last_agent_message: null,
    error: { codex_error_info: 'usage_limit_exceeded' } };
  const read = (...end: object[]) => codex(rows(...start, ...end), id, 'review', 'm');
  assert.throws(() => read(event(finish)), /quota_exhausted/);
  assert.throws(() => read(event({ ...finish, error: { codex_error_info: {
    http_connection_failed: { http_status_code: 401 } } } })), /auth_failed/);
  assert.throws(() => read(event({ ...finish, turn_id: 'other' })), /session_unconfirmed/);
  assert.throws(() => read(event(finish), event({ type: 'task_started' })), /session_unconfirmed/);
  assert.throws(() => read(event({ ...finish, error: { message: quota } })), /session_unconfirmed/);
  assert.throws(() => codex(rows(...start, event(finish)), id, 'other'), /session_unconfirmed/);
});

test('OpenCode: preserve retries, check completion, parent and provider, never use message text', () => {
  const user = { info: { sessionID: id, id: 'u', role: 'user' }, parts: [
    { sessionID: id, messageID: 'u', type: 'text', text: 'review' }] };
  const info = { sessionID: id, id: 'a', role: 'assistant', parentID: 'u', time: { completed: Date.now() },
    providerID: 'p', modelID: 'm' };
  const read = (data: object, override = {}) => opencode(JSON.stringify({ info: { id, directory: cwd },
    messages: [user, { info: { ...info, error: { name: 'APIError', data }, ...override }, parts: [] }] }), id, 'review', 'p/m');
  const error = { isRetryable: false, statusCode: 429, message: quota };
  assert.throws(() => read(error), /rate_limited/);
  assert.throws(() => read({ ...error, statusCode: 503 }), /service_unavailable/);
  assert.throws(() => read({ ...error, statusCode: 402 }), /insufficient_balance/);
  assert.throws(() => read({ ...error, responseBody: JSON.stringify({ error: { code: quota } }) }), /quota_exhausted/);
  assert.throws(() => read({ ...error, isRetryable: true }), /session_unconfirmed/);
  for (const invalid of [{ parentID: 'other' }, { providerID: 'other' }, { time: {} }])
    assert.throws(() => read(error, invalid), /session_unconfirmed/);
});

test('agy: no quota attribution to stale, partial, unrelated or already answered turns', () => {
  const input = { type: 'USER_INPUT', source: 'USER_EXPLICIT', step_index: 1, status: 'DONE',
    content: '<USER_REQUEST>\nreview\n</USER_REQUEST>' };
  const call = (...steps: object[]) => agy(rows(input, ...steps), 'review', undefined, id, undefined,
    () => ({ reason: 'quota_exhausted' }));
  assert.throws(() => call(), /quota_exhausted/);
  assert.throws(() => call({ ...input, step_index: 2 }), /session_unconfirmed/);
  assert.equal(call({ type: 'PLANNER_RESPONSE', source: 'MODEL', step_index: 2, status: 'DONE', content: quota }).text, quota);
  assert.equal(agyFailure('RESOURCE_EXHAUSTED (code 429): Individual quota reached.', Date.now()), undefined);
  assert.equal(agyFailure('E0101 00:00:00.0 1 errorreport.go:271] agent executor error: generating and executing: ' +
    'transport error (ResourceExhausted, HTTP 429): Individual quota reached. RESOURCE_EXHAUSTED (code 429): ' +
    'Individual quota reached.', Date.now() + 1000), undefined);
});
