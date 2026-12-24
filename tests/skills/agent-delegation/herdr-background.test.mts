import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agy, claudeTurn } from '../../../skills/agent-delegation/scripts/transcripts.mts';

const session = 'bda37f0b-461e-4319-a291-cfb1245fb201';
const start = { type: 'USER_INPUT', status: 'DONE', source: 'USER_EXPLICIT',
  content: '<USER_REQUEST>\nreview\n</USER_REQUEST>' };
function planner(content: string, tool_calls?: unknown[]) {
  return { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', model: 'test', content, tool_calls };
}
function launch(index: number) {
  return { type: 'GENERIC', source: 'MODEL', status: 'RUNNING',
    content: 'Created At: 2026-12-24T20:21:37+09:00\nTool is running as a background task with task id: ' +
      session + '/task-' + index + '\nTask Description: sleep 5' };
}
function notification(index: number, message?: string, sender = session) {
  const id = sender + '/task-' + index;
  return { type: 'SYSTEM_MESSAGE', source: 'SYSTEM', status: 'DONE',
    content: 'The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n' +
      '[Message] timestamp=2026-12-24T11:21:51Z sender=' + id + ' priority=MESSAGE_PRIORITY_HIGH content=' +
      (message ?? 'Task id "' + id + '" finished with result:\nCommand exited with code 2.') + '\n</SYSTEM_MESSAGE>' };
}
const rows = (...items: object[]) => items.map((r, step_index) => JSON.stringify({ ...r, step_index }) + '\n').join('');
const read = (...items: object[]) => agy(rows(start, ...items), 'review', 'test', session);
const calls = planner('starting', [{ name: 'run_command' }]);

test('agy: tools and intermediate replies are not proof; require every original task and a later reply', () => {
  assert.throws(() => read(calls));
  const partial = [calls, launch(2), launch(3), planner('waiting')];
  assert.throws(() => read(...partial), /background_pending/);
  partial.push(notification(3, 'Background command is still running after 4s: sleep 5'), planner('update'));
  assert.throws(() => read(...partial, notification(2), planner('one done')), /background_pending/);
  const both = [...partial, notification(3), planner('first'), notification(2)];
  assert.throws(() => read(...both), /background_pending/);
  assert.equal(read(...both, planner('final')).text, 'final');
  assert.equal(read(planner('normal')).text, 'normal');
  assert.equal(read(planner('original'), start, planner('later')).followUp, true);
});

test('agy: cancellation clears only its own task and still needs a subsequent planner reply', () => {
  const cancelled = (id: number) => {
    const row = notification(id);
    return { ...row, content: row.content.replace('finished with result:', 'was canceled with result:') };
  };
  const partial = [calls, launch(2), launch(3), planner('waiting'), cancelled(2)];
  assert.throws(() => read(...partial, cancelled(2), planner('interim')), /background_pending/);
  assert.throws(() => read(...partial, cancelled(3)), /background_pending/);
  assert.equal(read(...partial, cancelled(3), planner('stopped')).text, 'stopped');
  assert.equal(read(...partial, notification(3), planner('one finished')).text, 'one finished');
});

test('agy: duplicate, spoofed, stale and unrelated notifications do not retire a running task', () => {
  for (const noise of [notification(3), notification(2, undefined, 'other'),
      { ...notification(2), source: 'MODEL' }, { ...notification(2), type: 'GENERIC' },
      notification(3, notification(2).content), notification(2, 'Task id "other" finished with result:')]) {
    assert.throws(() => read(calls, launch(2), launch(3), notification(3), noise, planner('early')), /background_pending/);
  }
  assert.throws(() => read(calls, launch(2), planner('early'), start, notification(2), planner('other user')));
});

test('Claude: a duplicate completion must not take over a finished turn; unrelated IDs cannot satisfy pending tasks', () => {
  const base = { sessionId: session, cwd: process.cwd() };
  const answer = (text: string) => ({ type: 'assistant', message: { id: text, role: 'assistant', stop_reason: 'end_turn',
    content: [{ type: 'text', text }] } });
  const notice = (id: string) => ({ type: 'attachment', attachment: { type: 'queued_command',
    prompt: '<task-notification><task-id>' + id + '</task-id></task-notification>' } });
  const turns = [
    { type: 'user', message: { content: 'review' } },
    { type: 'assistant', message: { role: 'assistant', stop_reason: 'tool_use', content: [
      { type: 'tool_use', name: 'Bash', id: 'a', input: {} }, { type: 'tool_use', name: 'Agent', id: 'b', input: { run_in_background: true } }] } },
    ...['a', 'b'].map(id => ({ type: 'user', toolUseResult: { backgroundTaskId: id, isAsync: true },
      message: { content: [{ type: 'tool_result', tool_use_id: id }] } })),
    answer('interim'), { type: 'system', subtype: 'turn_duration', pendingBackgroundAgentCount: 2 },
    notice('b'), answer('one left'),
  ];
  const parse = (...more: object[]) => claudeTurn(rows(...[...turns, ...more].map((r, i) => ({
    ...base, ...r, uuid: String(i), parentUuid: i ? String(i - 1) : null }))), session, 'review');
  assert.throws(() => parse(notice('other')));
  const user = (kind: string, status: string) => ({ type: 'user', origin: { kind }, message: {
    content: '<task-notification><task-id>a</task-id><status>' + status + '</status></task-notification>' } });
  assert.throws(() => parse(user('human', 'completed'), answer('unrelated')));
  assert.throws(() => parse(user('task-notification', 'running'), answer('not yet')));
  assert.equal(parse(user('task-notification', 'failed'), answer('error summary')).text, 'error summary');
  assert.equal(parse(notice('a'), answer('final'), notice('b')).text, 'final');
  assert.equal(parse(notice('a'), answer('final'), { type: 'user', message: { content: 'new request' } }).followUp, true);
});
