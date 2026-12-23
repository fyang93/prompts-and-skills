// Offline only. Session files and the sole executable on PATH are fixtures.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';

const root = mkdtempSync(join(tmpdir(), 'hd-parent-'));
const { HOME, CLAUDE_CONFIG_DIR, CODEX_HOME, PATH } = process.env;
Object.assign(process.env, { HOME: root, CLAUDE_CONFIG_DIR: root, CODEX_HOME: root, PATH: root });
if (process.versions.bun) {
  const { mock } = await import('bun:test');
  const original = homedir;
  mock.module('node:os', () => ({ homedir: () => root }));
  after(() => { mock.module('node:os', () => ({ homedir: original })); });
}
after(() => {
  for (const [key, value] of Object.entries({ HOME, CLAUDE_CONFIG_DIR, CODEX_HOME, PATH })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});
assert.equal(homedir(), root);
const { parentKind, parentRequest } = await import('../../../skills/agent-delegation/scripts/parent.mts');
const id = '12345678-1234-1234-1234-123456789abc';
const pane = (agent: string, value = id, kind = 'id') => ({
  pane_id: 'w:p1', agent, agent_session: { agent, kind, value,
    source: agent === 'agy' ? 'herdr:antigravity_cli' : 'herdr:' + agent },
});
const pi = pane('pi', join(root, 'pi.jsonl'), 'path');
const oc = pane('opencode', 'ses_mock');
const reject = (p: ReturnType<typeof pane>) =>
  assert.throws(() => parentRequest(p), { message: 'user_request_unconfirmed' });
function save(path: string, ...rows: unknown[]) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, rows.map(r => JSON.stringify(r) + '\n').join(''));
}

test('require a matching native session hook, agent, binding kind and identity', () => {
  assert.throws(() => parentKind({ pane_id: 'p', agent: 'pi' }));
  for (const p of [pi, pane('claude'), pane('agy'), pane('codex'), oc]) {
    assert.equal(parentKind(p), p.agent);
    assert.equal(parentKind({ ...p, agent: undefined }), p.agent);
    for (const invalid of [
      { ...p, agent: 'other' },
      { ...p, agent_session: { ...p.agent_session, source: 'herdr:other' } },
      { ...p, agent_session: { ...p.agent_session, value: '../file.jsonl' } },
    ]) {
      assert.throws(() => parentKind(invalid));
      reject(invalid);
    }
  }
  assert.throws(() => parentKind({ ...pi, agent_session: { ...pi.agent_session, source: 'manual' } }),
    /pi_session_required/);
  for (const p of [pane('unknown'), pane('pi'), pane('opencode', '--help'), pane('opencode', '/x', 'path'),
    pane('agy', '/brain/other/transcript.jsonl', 'path')]) assert.throws(() => parentKind(p));
});

test('Pi walks only the current linked chain, stopping at completion, compaction or a gap', () => {
  const file = pi.agent_session.value;
  const user = { type: 'message', id: 'u', message: { role: 'user', content: [
    { type: 'text', text: ' 一 ' }, { type: 'image', text: 'hidden' }, { type: 'text', text: '二' }] } };
  const tool = { type: 'message', parentId: 'u', id: 't',
    message: { role: 'assistant', content: 'model', stopReason: 'toolUse' } };
  const result = { type: 'message', parentId: 't', id: 'r', message: { role: 'toolResult', content: 'tool' } };
  save(file, user, tool, result);
  assert.deepEqual(parentRequest(pi), ['u', ' 一 \n二']);
  save(file, user, tool, { ...result, type: 'compaction' });
  assert.deepEqual(parentRequest(pi), ['u', ' 一 \n二']);
  for (const row of [{ ...result, parentId: 'missing' },
    { ...result, message: { role: 'assistant', stopReason: 'aborted' } },
    { ...result, message: { role: 'assistant', stopReason: 'stop' } }]) {
    save(file, user, tool, row);
    reject(pi);
  }
  save(file, user, tool, result, { ...user, parentId: 'r', id: 'new', message: { role: 'user', content: 'next' } });
  assert.deepEqual(parentRequest(pi), ['new', 'next']);
  const link = join(root, 'linked.jsonl');
  symlinkSync(file, link);
  reject(pane('pi', link, 'path'));
  writeFileSync(file, JSON.stringify(user));
  reject(pi);
});

test('Claude separates actual input from tool-result user rows, summaries and branches', () => {
  const file = join(root, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'), id + '.jsonl');
  const p = pane('claude');
  const user = { sessionId: id, type: 'user', uuid: 'u', parentUuid: null,
    message: { role: 'user', content: [{ type: 'text', text: 'request' }] } };
  const call = { sessionId: id, type: 'assistant', uuid: 'a', parentUuid: 'u',
    message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tool' }] } };
  const result = { ...user, uuid: 'r', parentUuid: 'a', sourceToolAssistantUUID: 'a',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool', content: 'tool text' }] } };
  save(file, { ...user, uuid: 'old' }, user, call, result);
  for (const binding of [p, pane('claude', file, 'path')]) assert.deepEqual(parentRequest(binding), ['u', 'request']);
  const human = { ...user, origin: { kind: 'human' }, turnOrigin: 'human' };
  const next = { ...human, uuid: 'next', parentUuid: 'intermediate' };
  const history: [string, string][] = [];
  save(file, { ...user, uuid: 'unrelated' }, human,
    { ...user, uuid: 'intermediate', parentUuid: 'u', origin: { kind: 'agent' } }, next);
  parentRequest(p, history);
  assert.deepEqual(history, [['u', 'request']]);
  // Historical human queued_command is emitted with empty id (revoke-only); machine input is ignored.
  const qHistory: [string, string][] = [];
  save(file, human,
    { sessionId: id, type: 'attachment', uuid: 'q1', parentUuid: 'u', origin: { kind: 'human' },
      attachment: { type: 'queued_command', prompt: 'hd revoke --kind agy' } },
    { sessionId: id, type: 'attachment', uuid: 'q2', parentUuid: 'q1', origin: { kind: 'agent' },
      attachment: { type: 'queued_command', prompt: 'hd revoke --kind claude' } },
    { ...human, uuid: 'next2', parentUuid: 'q2' });
  parentRequest(p, qHistory);
  assert.deepEqual(qHistory, [['', 'hd revoke --kind agy'], ['u', 'request']]);
  const sibling = { ...call, uuid: 'b', parentUuid: 'a', message: { ...call.message,
    content: [{ type: 'tool_use', id: 'second' }] } };
  const other = { ...result, uuid: 'r2', parentUuid: 'b', sourceToolAssistantUUID: 'b',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'second' }] } };
  save(file, human, call, sibling, other, result);
  assert.deepEqual(parentRequest(p), ['u', 'request']);
  save(file, human, call, sibling, { ...other, sourceToolAssistantUUID: 'a' });
  reject(p);
  save(file, human, call, sibling, other, { ...result, sourceToolAssistantUUID: 'b' });
  reject(p);
  for (const row of [{ ...user, origin: { kind: 'agent' } }, { ...human, turnOrigin: 'agent' },
    { ...call, message: { role: 'assistant', stop_reason: 'end_turn' } },
    { ...call, parentUuid: 'old' }, { ...call, sessionId: 'different' }, { ...user, isSidechain: true },
    { ...call, message: { role: 'assistant', stop_reason: null, content: user.message.content } },
    { ...result, parentUuid: 'u' },
    { ...user, isMeta: true }, { ...user, isCompactSummary: true }, { ...result, message: user.message },
    { ...result, message: { role: 'user', content: [...result.message.content, ...user.message.content] } }]) {
    save(file, user, row);
    reject(p);
  }
});

test('Codex binds the latest started turn, not raw role=user context, final answers or other threads', () => {
  const file = join(root, 'sessions/2022/12/31/rollout-2022-12-31T23-59-59-' + id + '.jsonl');
  const p = pane('codex');
  const meta = { type: 'session_meta', payload: { id } };
  const event = (type: string, data = {}) => ({ type: 'event_msg', payload: { type, ...data } });
  const start = event('task_started', { turn_id: 'turn' });
  const item = { thread_id: id, turn_id: 'turn', item: { type: 'UserMessage', content: [{ type: 'Text', text: 'current' }] } };
  const current = event('item_completed', item);
  const raw = { type: 'response_item', payload: { type: 'message', role: 'user', content: 'context' } };
  save(file, meta, event('task_started', { turn_id: 'old' }), event('user_message', { message: 'old' }),
    event('task_complete'), start, raw, current, event('user_message', { message: 'current' }));
  for (const binding of [p, pane('codex', file, 'path')]) assert.deepEqual(parentRequest(binding), ['turn', 'current']);
  save(file, meta, start, current, event('error'));
  assert.deepEqual(parentRequest(p), ['turn', 'current']);
  for (const end of [event('task_complete'), event('turn_aborted'), start,
    event('item_completed', { ...item, item: { type: 'AgentMessage', phase: 'final_answer' } }),
    event('user_message', { message: 'conflict' }), event('item_completed', { ...item, thread_id: 'other' })]) {
    save(file, meta, start, current, end);
    reject(p);
  }
  const history = { type: 'response_item', payload: { data: 'x'.repeat(8 * 1024 * 1024) } };
  const fill = { type: 'response_item', payload: { data: '' } };
  const length = [start, current, fill].reduce((n, r) => n + JSON.stringify(r).length + 1, 0);
  fill.payload.data = 'x'.repeat(8 * 1024 * 1024 - length);
  save(file, meta, start, current, fill);
  assert.deepEqual(parentRequest(p), ['turn', 'current']);
  save(file, meta, history, start, current);
  assert.deepEqual(parentRequest(p), ['turn', 'current']);
  save(file, { ...meta, payload: { id: 'wrong' } }, history, start, current);
  reject(p);
  save(file, meta, start, raw);
  reject(p);
  save(file, meta, start, event('user_message', { message: 'literal' }), raw);
  assert.deepEqual(parentRequest(p), ['turn', 'literal']);
  save(file, meta, start, current, { type: 'response_item', payload: { role: 'assistant', phase: 'final_answer' } });
  reject(p);
  save(file, { ...meta, payload: { id: 'wrong' } }, start, current);
  reject(p);
  save(file, meta, start, current);
  save(file.replace('2022/12', '2023/12'), meta, start, current);
  reject(p);
});

test('agy uses the latest explicit step, excluding clock/model metadata and ambiguous wrappers', () => {
  const file = join(root, '.gemini/antigravity-cli/brain', id, '.system_generated/logs/transcript_full.jsonl');
  const p = pane('agy');
  const user = { step_index: 2, type: 'USER_INPUT', status: 'DONE', source: 'USER_EXPLICIT',
    content: '<USER_REQUEST>\nrequest\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nmodel\n</ADDITIONAL_METADATA>' };
  const tool = { step_index: 3, type: 'RUN_COMMAND', status: 'RUNNING', source: 'MODEL', content: 'output' };
  save(file, { ...user, step_index: 0, content: 'old' }, user, tool);
  for (const binding of [p, pane('agy', file, 'path')]) assert.deepEqual(parentRequest(binding), ['2', 'request']);
  const history: [string, string][] = [];
  parentRequest(p, history);
  assert.deepEqual(history, []);
  // Malformed earlier USER_INPUT step must not interrupt history walk.
  const revHistory: [string, string][] = [];
  save(file,
    { ...user, step_index: 0, content: '<USER_REQUEST>\nhd revoke --kind agy\n</USER_REQUEST>' },
    { ...user, step_index: 1, content: 'malformed' },
    user, tool);
  parentRequest(p, revHistory);
  assert.deepEqual(revHistory, [['0', 'hd revoke --kind agy']]);
  save(file, user, { ...tool, status: 'FAILED' });
  assert.deepEqual(parentRequest(p), ['2', 'request']);
  for (const row of [{ ...user, source: 'MODEL' }, { ...user, status: 'RUNNING' },
    { ...user, content: user.content + '\n<USER_REQUEST>\nextra\n</USER_REQUEST>' },
    { ...user, content: '<USER_REQUEST>\ntext\n<ADDITIONAL_METADATA>\nmodel\n</USER_REQUEST>' },
    { ...tool, type: 'PLANNER_RESPONSE', status: 'DONE' }, { ...tool, step_index: 1 }]) {
    save(file, user, row);
    reject(p);
  }
  // A background-task wakeup (SYSTEM_MESSAGE) resumes the same user turn after an interim status reply.
  const waiting = { step_index: 3, type: 'PLANNER_RESPONSE', status: 'DONE', source: 'MODEL' };
  const wakeup = { step_index: 4, type: 'SYSTEM_MESSAGE', status: 'DONE', source: 'SYSTEM', content: 'task done' };
  const resumed = { step_index: 5, type: 'PLANNER_RESPONSE', status: 'DONE', source: 'MODEL', tool_calls: [{}] };
  save(file, user, waiting, wakeup, resumed);
  assert.deepEqual(parentRequest(p), ['2', 'request']);
  save(file, user, waiting, wakeup, { ...waiting, step_index: 5 });
  reject(p);
  save(file, user, waiting, { ...wakeup, source: 'MODEL' }, resumed);
  reject(p);
  save(file, user, { ...waiting, status: 'CANCELLED' }, wakeup, resumed);
  reject(p);
});

test('OpenCode reads only a bound export and ignores synthetic, ignored and tool parts', () => {
  const sessionID = oc.agent_session.value;
  const part = { sessionID, messageID: 'u', type: 'text', text: 'request' };
  const user = { info: { sessionID, role: 'user', id: 'u' }, parts: [
    part, { ...part, synthetic: true, text: 'context' }, { ...part, ignored: true, text: 'ignored' }] };
  const tool = { info: { sessionID, role: 'assistant', id: 'a', parentID: 'u', finish: 'tool-calls' },
    parts: [{ ...part, messageID: 'a', text: 'output' }] };
  function exported(messages: unknown[], id = sessionID) {
    const data = JSON.stringify({ info: { id }, messages });
    writeFileSync(join(root, 'opencode'), '#!/bin/sh\n[ "$*" = "export ses_mock --pure" ] || exit 1\n' +
      "printf '%s' '" + data + "'\n", { mode: 0o700 });
  }
  exported([user, tool]);
  assert.deepEqual(parentRequest(oc), ['u', 'request']);
  exported([user, { ...tool, info: { ...tool.info, error: {} } }]);
  assert.deepEqual(parentRequest(oc), ['u', 'request']);
  for (const last of [{ ...user, parts: [{ ...part, synthetic: true }] },
    { ...user, parts: [{ ...part, messageID: 'other' }] },
    ...[{ finish: 'stop' }, { error: { name: 'MessageAbortedError' } }, { error: {}, parentID: 'other' }, { parentID: 'other' }, { sessionID: 'other' }]
      .map(info => ({ ...tool, info: { ...tool.info, ...info } }))]) {
    exported([user, last]);
    reject(oc);
  }
  exported([user], 'stranger');
  reject(oc);
  exported([user, { ...tool, info: { ...tool.info, finish: undefined } }]);
  assert.deepEqual(parentRequest(oc), ['u', 'request']);
  // Malformed large exports are not a reason to trust the saved grant.
  writeFileSync(join(root, 'opencode'), '#!/bin/sh\nhead -c 9000000 /dev/zero\n', { mode: 0o700 });
  reject(oc);
  rmSync(join(root, 'opencode'));
  reject(oc);
});
