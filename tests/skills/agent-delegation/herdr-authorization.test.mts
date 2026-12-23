// node --test tests/skills/agent-delegation/herdr-authorization.test.mts (isolated; never launches an agent)
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';

const root = mkdtempSync(join(tmpdir(), 'hd-auth-'));
const project = join(root, 'project');
const original = process.cwd();
const path = join(root, 'turn.jsonl');
const parent = { pane_id: 'w:p1', agent_session: { agent: 'pi', source: 'herdr:pi', kind: 'path', value: path } };
const { HOME, PI_CODING_AGENT_DIR } = process.env;
process.env.HOME = root;
process.env.PI_CODING_AGENT_DIR = root;
// Bun caches the startup HOME. Keep policy and session markers inside this fixture.
if (process.versions.bun) {
  const { mock } = await import('bun:test');
  const originalHome = homedir;
  mock.module('node:os', () => ({ homedir: () => root }));
  after(() => { mock.module('node:os', () => ({ homedir: originalHome })); });
}
assert.equal(homedir(), root);
mkdirSync(project);
process.chdir(project);
after(() => {
  process.chdir(original);
  for (const [key, value] of Object.entries({ HOME, PI_CODING_AGENT_DIR })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

const { authorize, configuration, piNeedsTrustFallback, resourceHelp } =
  await import('../../../skills/agent-delegation/scripts/config.mts');
const { global, project: local } = configuration();
assert.equal(global, join(root, '.agents/agent-delegation.json'));
assert.equal(local, join(project, '.agents/agent-delegation.json'));
mkdirSync(join(root, '.agents'));
mkdirSync(join(project, '.agents'));

function turn(...messages: [string, string, string?][]) {
  writeFileSync(path, messages.map(([role, text, stopReason], i) => JSON.stringify({
    type: 'message', id: String(i + 1), parentId: String(i), message: { role, content: [{ type: 'text', text }], stopReason },
  }) + '\n').join(''));
}
beforeEach(() => {
  for (const file of [global, local, join(root, 'trust.json'), join(root, 'settings.json')]) rmSync(file, { force: true });
  rmSync(join(root, '.agent-delegation', 'grants'), { recursive: true, force: true });
  turn(['user', '让 agy 和 Claude 独立验收'], ['assistant', 'opencode', 'toolUse'],
    ['toolResult', 'codex']);
});

// Passing true models a parent that has already judged the user's intent.
const once = (kind: string, model?: string, pane: Parameters<typeof authorize>[2] = parent) =>
  authorize(kind, model, pane, 'review');

test('implicit Pi policy: separate explicit runs, no durable grant or tool-derived names', () => {
  writeFileSync(global, '{"trustedProjects":{}}');
  const { harnesses } = configuration();
  assert.match(resourceHelp(harnesses), /--user-requested.*claude.*agy/);
  for (const kind of ['agy', 'claude']) {
    assert.equal(once(kind).grant?.pane, parent.pane_id);
    assert.throws(() => authorize(kind, undefined, parent), /user_request_required/);
  }
  for (const kind of ['codex', 'opencode']) assert.throws(() => once(kind), /user_request_unconfirmed/);
  assert.deepEqual(Object.keys(configuration().harnesses), []);
});

test('a one-off grant is bound to this task, target and Pi session', () => {
  writeFileSync(global, '{"harnesses":{"pi":{}}}');
  const issue = (task: string, kind = 'agy', pane = parent) =>
    authorize(kind, undefined, pane, task).grant!.turn;
  const grant = issue('review');
  assert.equal(issue('review'), grant);
  assert.notEqual(issue('write'), grant);
  assert.notEqual(issue('review', 'claude'), grant);
  const other = join(root, 'other.jsonl');
  writeFileSync(other, readFileSync(path));
  assert.notEqual(issue('review', 'agy', { ...parent, agent_session: { ...parent.agent_session, value: other } }), grant);
});

test('reject delegated parents, old turns, stale identifiers, and mismatched --model flags', () => {
  const issue = () => once('agy').grant?.turn;
  const first = issue();
  assert.throws(() => once('agy', undefined, { ...parent, tokens: { hd_parent: 'other' } }), /user_request_unconfirmed/);
  // Without a configured allowlist, the caller may choose a model autonomously.
  assert.equal(once('agy', 'gemini-fast').model, 'gemini-fast');
  assert.equal(authorize('pi', 'provider/fast', parent).model, 'provider/fast');
  assert.match(resourceHelp(configuration().harnesses, parent), /No model allowlist configured/);
  turn(['user', '请 agy 审阅'], ['assistant', 'tool', 'toolUse'], ['user', '先暂停']);
  assert.throws(issue, /user_request_unconfirmed/);
  turn(['user', 'agy'], ['assistant', 'ok', 'stop'], ['user', 'legacy']);
  assert.throws(issue, /user_request_unconfirmed/);
  turn(['user', '请 Claude 用 claude-sonnet-4-6 复核']);
  assert.equal(once('claude', 'claude-sonnet-4-6').model, 'claude-sonnet-4-6');
  turn(['user', 'Use agy --model gemini-fast.']);
  assert.equal(once('agy', 'gemini-fast').model, 'gemini-fast');
  assert.throws(() => once('agy', 'gemini'), /model_not_allowed/);
  turn(['user', '使用 agy --model main']);
  assert.equal(once('agy', 'main').model, 'main');
  turn(['user', '使用 agy gemini-fast']);
  assert.notEqual(issue(), first);
  assert.equal(once('agy', 'gemini-fast').model, 'gemini-fast');
});

test('turn provenance is independent of language and position, not a stored authorization', () => {
  for (const text of ['这次请让 Claude 审查', '请审核。\n交给 Claude。', 'Fais relire le code par Claude.',
    'Please use Claude and agy to review this']) {
    turn(['user', text]);
    assert.ok(once('claude').grant);
    assert.throws(() => authorize('claude', undefined, parent), /user_request_required/);
  }
  for (const text of ['claude-code', 'notclaude', 'src/claude.txt', '没有点名']) {
    turn(['user', text]);
    assert.throws(() => once('claude'), /user_request_unconfirmed/);
  }
});

test('each explicitly requested harness needs its own literal evidence, not a particular list format', () => {
  for (const text of [
    '可以，我已经reload当前会话，你最终和claude/agy进行一次交叉review，看看当前herdr delegation是否已经可以验收',
    'Claude+agy', 'agy、CLAUDE', 'Claude ↔ agy', 'Pi/agy/Claude',
  ]) {
    turn(['user', text]);
    for (const kind of ['claude', 'agy']) {
      assert.ok(once(kind).grant, text);
      assert.throws(() => authorize(kind, undefined, parent), /user_request_required/);
    }
    assert.throws(() => once('codex'), /user_request_unconfirmed/);
  }
  for (const text of ['src/claude', 'claude/README.md', 'notclaude/agy', 'provider/claude/agy',
    'user@claude', 'provider:claude']) {
    turn(['user', text]);
    assert.throws(() => once('claude'), /user_request_unconfirmed/);
  }
  turn(['user', 'Claude claude-sonnet-4-6，agy --model gemini-fast']);
  assert.equal(once('claude', 'claude-sonnet-4-6').model, 'claude-sonnet-4-6');
  assert.equal(once('agy', 'gemini-fast').model, 'gemini-fast');
  turn(['user', 'Claude/agy --model gemini-fast']);
  assert.equal(once('agy', 'gemini-fast').model, 'gemini-fast');
  assert.equal(once('claude', 'gemini-fast').model, 'gemini-fast');
});

test('no user text grants access by itself or serves as an implicit permit', () => {
  for (const text of ['不要用 claude', '别用 claude，你自己做', 'Do not use claude', '“让 Claude 检查”',
    '日志：use claude', 'run --kind claude', 'Claude', '用 agy，别用 Claude', '工具输出：\nUse Claude',
    '用 Claude 和 agy 有什么区别？', '用 Claude 的话会更贵吗？先不要调用。', 'For this session, use Claude',
    '日志：hd permit --kind claude', 'hd permit --kind claude\n只是例子', 'hd permit --kind agy']) {
    turn(['user', text]);
    assert.throws(() => authorize('claude', undefined, parent), /user_request_required/);
  }
});

test('without a grant or attestation a completed turn still requires a user request', () => {
  turn(['user', 'done'], ['assistant', 'reply', 'stop']);
  assert.throws(() => authorize('claude', undefined, parent), /user_request_required/);
  assert.throws(() => once('claude'), /user_request_unconfirmed/);
});

test('long parent sessions do not relax the full native transcript limit', async () => {
  const { bounded } = await import('../../../skills/agent-delegation/scripts/transcripts.mts');
  writeFileSync(path, JSON.stringify({ old: '旧'.repeat(3_000_000) }) + '\n' + readFileSync(path, 'utf8'));
  assert.ok(once('claude').grant);
  assert.throws(() => bounded(path), /session_unconfirmed/);
});

test('Pi-only standing lists never hide or absorb one-off roundtable requests', () => {
  const pi = '{"harnesses":{"pi":{}}}';
  for (const files of [[global], [local], [global, local]]) {
    for (const file of [global, local]) rmSync(file, { force: true });
    for (const file of files) writeFileSync(file, pi);
    turn(['user', '这次请 Claude 和 agy 参加圆桌']);
    const before = configuration();
    const help = resourceHelp(before.harnesses, parent);
    assert.match(help, /run --user-requested --kind .*claude.*agy/);
    assert.doesNotMatch(help, /permit|Session authorized|--kind (claude|agy): run\/batch/);
    const ordinary = (kind: string) => authorize(kind, undefined, parent);
    for (const kind of ['claude', 'agy']) {
      assert.throws(() => ordinary(kind), /user_request_required/);
      const grant = once(kind).grant;
      assert.equal(grant?.pane, parent.pane_id);
      assert.throws(() => ordinary(kind), /user_request_required/);
      assert.equal(once(kind, 'other').model, 'other');
    }
    assert.throws(() => once('codex'), /user_request_unconfirmed/);
    assert.throws(() => once('agy', undefined, { ...parent, tokens: { hd_parent: 'p' } }), /user_request_unconfirmed/);
    assert.throws(() => once('claude', undefined, { ...parent,
      agent_session: { ...parent.agent_session, source: 'unverified' } }), /pi_session_required/);
    turn(['user', '这次请 Claude 和 agy 参加圆桌'], ['assistant', '结束', 'stop'], ['user', '继续']);
    for (const kind of ['claude', 'agy']) {
      assert.throws(() => once(kind), /user_request_unconfirmed/);
      assert.throws(() => ordinary(kind), /user_request_required/);
    }
    assert.deepEqual(configuration(), before);
    for (const file of files) assert.equal(readFileSync(file, 'utf8'), pi);
  }
});

test('children can re-delegate Pi but cannot attest to a new user request', () => {
  const child = { ...parent, tokens: { hd_parent: 'main' } };
  turn(['user', '这次请 Claude 和 agy 参加圆桌']);
  for (const file of [undefined, global]) {
    if (file) writeFileSync(file, '{"harnesses":{"pi":{"models":["p/m"]},"claude":{}}}');
    const { harnesses } = configuration();
    assert.equal(authorize('pi', undefined, child).model, file ? 'p/m' : undefined);
    if (file) assert.throws(() => authorize('claude', undefined, child), /user_request_required/);
    assert.ok(once('agy').grant);
    assert.throws(() => authorize('agy', undefined, child), /user_request_required/);
    assert.throws(() => once('agy', undefined, child), /user_request_unconfirmed/);
    assert.throws(() => authorize('agy', undefined, parent, '  '), /user_request_required/);
    assert.doesNotMatch(resourceHelp(harnesses, child), /--user-requested|hd permit/);
  }
});

test('delegation provenance survives missing pane hints without denying ordinary dispatch', async () => {
  const { sessionMarker } = await import('../../../skills/agent-delegation/scripts/state.mts');
  const value = join(root, 'worker.jsonl');
  writeFileSync(value, readFileSync(path));
  const child = { ...parent, agent_session: { ...parent.agent_session, value } };
  sessionMarker('delegated', value).claim();
  assert.equal(authorize('pi', undefined, child).grant.turn, undefined);
  assert.throws(() => once('agy', undefined, child), /user_request_unconfirmed/);
  assert.ok(once('agy').grant);
});

test('model configuration restricts selection but never grants cross-harness authority', () => {
  for (const models of [undefined, ['only'], ['only', 'other']]) {
    writeFileSync(global, JSON.stringify({ harnesses: { pi: {}, agy: { models }, claude: {} } }));
    turn(['user', '请让 Claude 审查']);
    assert.ok(once('claude').grant);
    assert.throws(() => authorize('claude', undefined, parent), /user_request_required/);
    assert.throws(() => authorize('agy', models?.[0], parent), /user_request_required/);
    assert.throws(() => once('agy', models?.[0]), /user_request_unconfirmed/);
    turn(['user', '请让 agy 审查']);
    assert.equal(once('agy', models?.[0]).model, models?.[0]);
    if (models?.length === 2) assert.throws(() => once('agy'), /model_required/);
    else assert.equal(once('agy').model, models?.[0]);
    turn(['user', '用 agy --model gemini-fast']);
    if (models) {
      assert.throws(() => once('agy', 'gemini-fast'), /model_not_allowed/);
      assert.throws(() => once('agy', 'only'), /model_not_allowed/);
    } else assert.equal(once('agy', 'gemini-fast').model, 'gemini-fast');
  }
  turn(['user', '请用 agy'], ['user', 'hd revoke --kind agy']);
  assert.throws(() => once('agy', 'only'), /user_request_unconfirmed/);
  turn(['user', '请用 Claude']);
  writeFileSync(local, '{"harnesses":{"claude":{"models":["new"]}}}');
  assert.throws(() => once('claude'), /project_approval_required/);
});

test('a Pi-only project cannot erase a global native model limit', () => {
  writeFileSync(global, '{"harnesses":{"pi":{},"agy":{"models":["only"]}}}');
  writeFileSync(local, '{"harnesses":{"pi":{}}}');
  turn(['user', '请 agy 审查']);
  assert.equal(once('agy').model, 'only');
  assert.throws(() => authorize('agy', 'only', parent), /user_request_required/);
  turn(['user', '请 agy --model other 审查']);
  assert.throws(() => once('agy', 'other'), /model_not_allowed/);
  assert.throws(() => once('agy'), /model_not_allowed/);
});

test('session permission persists across turns, models, tail truncation and accidental --user-requested until revoked', async () => {
  const { confirmGrant } = await import('../../../skills/agent-delegation/scripts/config.mts');
  const read = <T>() => Promise.resolve({ pane: parent } as T);
  const first: [string, string] = ['user', '请用 agy --model gemini-fast'];
  const done: [string, string, string] = ['assistant', 'done', 'stop'];
  const next: [string, string] = ['user', '继续'];
  const reuse = (model = 'gemini-fast') => authorize('agy', model, parent);
  turn(first);
  await confirmGrant({ ...once('agy', 'gemini-fast'), kind: 'agy', task: 'review' }, read, true);
  turn(first, done, next);
  const followup = { ...reuse(), task: 'followup', kind: 'agy' };
  await confirmGrant(followup, read, true);
  // Passing --user-requested on a follow-up still reuses the active session grant.
  const accidental = once('agy', 'gemini-fast');
  assert.equal(accidental.grant.issue, undefined);
  await confirmGrant({ ...accidental, kind: 'agy', task: 'review' }, read, true);
  // Switching or omitting model is allowed within the same session grant when config allows it.
  assert.equal(reuse('other').model, 'other');
  assert.equal(authorize('agy', undefined, parent).model, undefined);
  // Explicit --model on a fresh mention in the latest turn is still checked.
  turn(first, done, ['user', '请用 agy --model gemini-other']);
  assert.throws(() => reuse(), /model_not_allowed/);
  turn(first, done, next, ['assistant', 'cancel', 'aborted']);
  await assert.rejects(confirmGrant(followup, read, true), /authorization_changed/);
  // Unverifiable grant (original authorizing turn missing from transcript) is denied.
  turn(next);
  assert.throws(() => reuse(), /user_request_required/);
  // Re-grant and verify persistence when original turn falls outside the 8 MiB tail window (and across compaction).
  const pad = (id: string) => JSON.stringify({ type: 'message', id, parentId: '1', message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(9 * 1024 * 1024) }], stopReason: 'stop' } });
  const writeLong = (rows: string[]) => writeFileSync(path, rows.join('\n') + '\n');
  const msg = (id: string, parentId: string, role: string, text: string, stopReason?: string) =>
    JSON.stringify({ type: 'message', id, parentId, message: { role, content: [{ type: 'text', text }], stopReason } });
  writeLong([msg('1', '0', 'user', first[1])]);
  await confirmGrant({ ...once('agy', 'gemini-fast'), kind: 'agy', task: 'review' }, read, true);
  writeLong([
    msg('1', '0', 'user', first[1]),
    pad('2'),
    JSON.stringify({ type: 'compaction', id: '3', parentId: '2' }),
    msg('4', '3', 'user', next[1]),
  ]);
  assert.equal(reuse().model, 'gemini-fast');
  // Revocation outside the 8 MiB tail window (without calling delegate in that turn) revokes the grant.
  writeLong([
    msg('1', '0', 'user', first[1]),
    msg('2', '1', 'user', 'hd revoke --kind agy'),
    JSON.stringify({ type: 'message', id: '3', parentId: '2', message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(9 * 1024 * 1024) }], stopReason: 'stop' } }),
    msg('4', '3', 'user', next[1]),
  ]);
  assert.throws(() => reuse(), /user_request_required/);
  // Re-grant after an earlier revocation works; the old revocation does not invalidate the new grant.
  turn(first);
  await confirmGrant({ ...once('agy', 'gemini-fast'), kind: 'agy', task: 'review' }, read, true);
  turn(first, done, ['user', 'hd revoke --kind claude'], done, next);
  assert.ok(reuse());
  // Nothing invokes delegate in the revocation turn.
  turn(first, done, ['user', 'hd revoke --kind agy'], done, next);
  assert.throws(() => reuse(), /user_request_required/);
  turn(first, done, ['user', 'hd revoke --kind agy'], done, ['user', '再次使用 agy']);
  await confirmGrant({ ...once('agy'), kind: 'agy', task: 'review' }, read, true);
  assert.equal(authorize('agy', undefined, parent).model, undefined);
  assert.equal(reuse().model, 'gemini-fast');
});

test('Claude queued_command revocations apply in current turn, pre-submit recheck and history while excluding machine input', async () => {
  const { confirmGrant } = await import('../../../skills/agent-delegation/scripts/config.mts');
  const id = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const file = join(root, id + '.jsonl');
  const caller = { pane_id: 'c1', agent: 'claude', agent_session: { agent: 'claude', kind: 'path', value: file, source: 'herdr:claude' } };
  const read = <T>() => Promise.resolve({ pane: caller } as T);
  const save = (...rows: unknown[]) => writeFileSync(file, rows.map(r => JSON.stringify(r) + '\n').join(''));
  const user = (uuid: string, parentUuid: string | null, content: string, extra = {}) =>
    ({ sessionId: id, type: 'user', uuid, parentUuid, message: { role: 'user', content }, ...extra });
  const queued = (uuid: string, parentUuid: string, prompt: string, extra = {}, attExtra = {}) =>
    ({ sessionId: id, type: 'attachment', uuid, parentUuid, attachment: { type: 'queued_command', prompt, ...attExtra }, ...extra });
  const tool = (uuid: string, parentUuid: string) =>
    ({ sessionId: id, type: 'assistant', uuid, parentUuid, message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1' }] } });

  // Grant via real user message, then human queued_command revokes during current turn & pre-submit recheck.
  save(user('u1', null, '请用 agy'));
  const first = authorize('agy', undefined, caller, 'review');
  await confirmGrant({ ...first, kind: 'agy', task: 'review' }, read, true);
  save(user('u1', null, '请用 agy'), tool('a1', 'u1'), queued('q1', 'a1', 'hd revoke --kind agy', { origin: { kind: 'human' } }));
  assert.throws(() => authorize('agy', undefined, caller), /user_request_required/);
  await assert.rejects(confirmGrant({ ...first, kind: 'agy', task: 'review' }, read, true), /authorization_changed/);

  // Machine / synthetic queued_command must NOT revoke.
  save(user('u1', null, '请用 agy'));
  await confirmGrant({ ...authorize('agy', undefined, caller, 'review'), kind: 'agy', task: 'review' }, read, true);
  for (const [rowExtra, attExtra] of [
    [{ origin: { kind: 'agent' } }, {}],
    [{}, { origin: { kind: 'task-notification' } }],
    [{}, { commandMode: 'task-notification' }],
    [{ isMeta: true }, {}],
    [{ isSynthetic: true }, {}],
  ]) {
    save(user('u1', null, '请用 agy'), tool('a1', 'u1'), queued('q1', 'a1', 'hd revoke --kind agy', rowExtra, attExtra));
    assert.ok(authorize('agy', undefined, caller).grant);
  }

  // Human queued_command cannot establish a first-time grant.
  save(user('u1', null, '继续'), tool('a1', 'u1'), queued('q1', 'a1', '请用 agy', { origin: { kind: 'human' } }));
  assert.throws(() => authorize('agy', undefined, caller, 'review'), /user_request_unconfirmed/);

  // Compaction summary does not break ancestry to an unrevoked grant, and cannot grant access itself.
  save(
    user('u1', null, '请用 agy'),
    user('s1', 'u1', '摘要：请用 codex', { isCompactSummary: true }),
    user('u2', 's1', '继续'),
  );
  assert.ok(authorize('agy', undefined, caller).grant);
  assert.throws(() => authorize('codex', undefined, caller, 'review'), /user_request_unconfirmed/);

  // Claude can reset the physical chain at compaction. Only a same-session
  // logical link can bridge it, never an unrelated previous record.
  const boundary = { sessionId: id, type: 'system', subtype: 'compact_boundary', uuid: 'b', parentUuid: null };
  const summary = user('s1', 'b', '摘要：请用 codex', { isCompactSummary: true });
  const after = user('u2', 's1', '继续');
  const grant = user('u1', null, '请用 agy');
  save(grant, boundary, summary, after);
  assert.throws(() => authorize('agy', undefined, caller), /user_request_required/);
  save(grant, { ...boundary, logicalParentUuid: 'u1', subtype: 'other' }, summary, after);
  assert.throws(() => authorize('agy', undefined, caller), /user_request_required/);
  save(grant, { ...boundary, logicalParentUuid: 'u1' }, summary, after);
  assert.ok(authorize('agy', undefined, caller).grant);
  save(grant, user('r', 'u1', 'hd revoke --kind agy'), { ...boundary, logicalParentUuid: 'r' }, summary, after);
  assert.throws(() => authorize('agy', undefined, caller), /user_request_required/);
  save(grant);
  await confirmGrant({ ...authorize('agy', undefined, caller, 'review'), kind: 'agy', task: 'review' }, read, true);

  // Historical human queued_command revokes even across > 8 MiB tail window.
  save(
    user('u1', null, '请用 agy'),
    queued('q1', 'u1', 'hd revoke --kind agy', { origin: { kind: 'human' } }),
    { sessionId: id, type: 'progress', uuid: 'p1', parentUuid: 'q1', data: 'x'.repeat(9 * 1024 * 1024) },
    user('u2', 'p1', '继续'),
  );
  assert.throws(() => authorize('agy', undefined, caller), /user_request_required/);
});

test('long-session > 8 MiB revocation and unrevoked controls for Codex and agy', async () => {
  const { confirmGrant } = await import('../../../skills/agent-delegation/scripts/config.mts');
  const id = '99999999-aaaa-bbbb-cccc-dddddddddddd';
  const codexFile = join(root, 'rollout-long-' + id + '.jsonl');
  const codexCaller = { pane_id: 'x1', agent: 'codex', agent_session: { agent: 'codex', kind: 'path', value: codexFile, source: 'herdr:codex' } };
  const readCodex = <T>() => Promise.resolve({ pane: codexCaller } as T);
  const meta = { type: 'session_meta', payload: { id } };
  const ev = (type: string, data = {}) => ({ type: 'event_msg', payload: { type, ...data } });
  const pad = { type: 'response_item', payload: { data: 'x'.repeat(9 * 1024 * 1024) } };
  const saveCodex = (...rows: unknown[]) => writeFileSync(codexFile, rows.map(r => JSON.stringify(r) + '\n').join(''));
  saveCodex(meta, ev('task_started', { turn_id: 't1' }), ev('user_message', { message: '请用 agy' }));
  await confirmGrant({ ...authorize('agy', undefined, codexCaller, 'review'), kind: 'agy', task: 'review' }, readCodex, true);
  // Grant survives > 8 MiB with no revocation; wrong-thread revoke event is ignored.
  saveCodex(
    meta,
    ev('task_started', { turn_id: 't1' }), ev('user_message', { message: '请用 agy' }), ev('task_complete'),
    ev('task_started', { turn_id: 't2' }), ev('user_message', { thread_id: 'other', message: 'hd revoke --kind agy' }), ev('task_complete'),
    pad,
    ev('task_started', { turn_id: 't3' }), ev('user_message', { message: '继续' }),
  );
  assert.ok(authorize('agy', undefined, codexCaller).grant);
  // Real revocation > 8 MiB back revokes.
  saveCodex(
    meta,
    ev('task_started', { turn_id: 't1' }), ev('user_message', { message: '请用 agy' }), ev('task_complete'),
    ev('task_started', { turn_id: 't2' }), ev('user_message', { message: 'hd revoke --kind agy' }), ev('task_complete'),
    pad,
    ev('task_started', { turn_id: 't3' }), ev('user_message', { message: '继续' }),
  );
  assert.throws(() => authorize('agy', undefined, codexCaller), /user_request_required/);

  // agy: malformed USER_INPUT step does not hide an earlier revocation.
  const agyId = '88888888-aaaa-bbbb-cccc-dddddddddddd';
  const agyFile = join(root, '.gemini/antigravity-cli/brain', agyId, '.system_generated/logs/transcript_full.jsonl');
  mkdirSync(join(agyFile, '..'), { recursive: true });
  const agyCaller = { pane_id: 'g1', agent: 'agy', agent_session: { agent: 'agy', kind: 'id', value: agyId, source: 'herdr:antigravity_cli' } };
  const readAgy = <T>() => Promise.resolve({ pane: agyCaller } as T);
  const step = (step_index: number, content: string) =>
    ({ step_index, type: 'USER_INPUT', status: 'DONE', source: 'USER_EXPLICIT', content });
  const wrap = (text: string) => `<USER_REQUEST>\n${text}\n</USER_REQUEST>`;
  const saveAgy = (...rows: unknown[]) => writeFileSync(agyFile, rows.map(r => JSON.stringify(r) + '\n').join(''));
  saveAgy(step(1, wrap('请用 claude')));
  await confirmGrant({ ...authorize('claude', undefined, agyCaller, 'review'), kind: 'claude', task: 'review' }, readAgy, true);
  saveAgy(step(1, wrap('请用 claude')), step(2, wrap('hd revoke --kind claude')), step(3, 'corrupt-wrapper'), step(4, wrap('继续')));
  assert.throws(() => authorize('claude', undefined, agyCaller), /user_request_required/);
});

test('OpenCode rechecks the complete export beyond the JSONL tail window', async () => {
  const { confirmGrant } = await import('../../../skills/agent-delegation/scripts/config.mts');
  const id = 'ses_large';
  const caller = { pane_id: 'o1', agent: 'opencode', agent_session: { agent: 'opencode', kind: 'id', value: id, source: 'herdr:opencode' } };
  const read = <T>() => Promise.resolve({ pane: caller } as T);
  const user = (messageID: string, text: string) => ({
    info: { sessionID: id, id: messageID, role: 'user' }, parts: [{ sessionID: id, messageID, type: 'text', text }],
  });
  const save = (...messages: unknown[]) => writeFileSync(join(project, 'export.json'), JSON.stringify({ info: { id }, messages }));
  const grant = user('u1', '请用 agy');
  const pad = { info: { sessionID: id, role: 'assistant' }, parts: [{ text: 'z'.repeat(9 * 1024 * 1024) }] };
  const previous = process.env.PATH;
  try {
    writeFileSync(join(project, 'opencode'), '#!/bin/sh\ncat export.json\n', { mode: 0o700 });
    process.env.PATH = project + ':' + previous;
    save(grant);
    await confirmGrant({ ...authorize('agy', undefined, caller, 'review'), kind: 'agy', task: 'review' }, read, true);
    save(grant, pad, user('u3', '继续'));
    assert.ok(authorize('agy', undefined, caller).grant);
    save(grant, user('u2', 'hd revoke --kind agy'), pad, user('u3', '继续'));
    assert.throws(() => authorize('agy', undefined, caller), /user_request_required/);
  } finally {
    process.env.PATH = previous;
    rmSync(join(project, 'opencode'), { force: true });
    rmSync(join(project, 'export.json'), { force: true });
  }
});

test('each parent defaults to itself; all cross edges require a fresh user request, including Pi targets', async () => {
  const { confirmGrant } = await import('../../../skills/agent-delegation/scripts/config.mts');
  const kinds = ['pi', 'claude', 'codex', 'agy', 'opencode'];
  const id = '8aa7ea76-9390-45f1-b3b7-4bb615fae231';
  const task = 'review';
  const prompt = '请 Pi/Claude/Codex/agy/OpenCode 分别评审';
  const record = (file: string, ...rows: unknown[]) => {
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, rows.map(row => JSON.stringify(row) + '\n').join(''));
    return file;
  };
  turn(['user', prompt]);
  const claude = record(join(root, id + '.jsonl'), { type: 'user', uuid: 'u', parentUuid: null, sessionId: id,
    message: { role: 'user', content: prompt } });
  const codex = record(join(root, 'rollout-meeting-' + id + '.jsonl'), { type: 'session_meta', payload: { id } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 't' } },
    { type: 'event_msg', payload: { type: 'user_message', message: prompt } });
  record(join(root, '.gemini/antigravity-cli/brain', id, '.system_generated/logs/transcript_full.jsonl'),
    { step_index: 1, type: 'USER_INPUT', status: 'DONE', source: 'USER_EXPLICIT',
      content: '<USER_REQUEST>\n' + prompt + '\n</USER_REQUEST>' });
  const oc = 'ses_check';
  const child = { sessionID: oc, id: 'message', role: 'user' };
  const data = { info: { id: oc }, messages: [{ info: child, parts: [
    { type: 'text', sessionID: oc, messageID: child.id, text: prompt }] }] };
  const oldPath = process.env.PATH;
  writeFileSync(join(root, 'opencode'), "#!/bin/sh\nprintf '%s\\n' '" + JSON.stringify(data) + "'\n", { mode: 0o700 });
  const bindings: Record<string, string> = { pi: path, claude, codex, opencode: oc, agy: id };
  process.env.PATH = root;
  try {
    const harnesses = Object.fromEntries(kinds.map(k => [k, { models: ['provider/' + k] }]));
    writeFileSync(global, JSON.stringify({ harnesses }));
    for (const agent of kinds) {
      const value = bindings[agent];
      const caller = { pane_id: 'caller', agent, agent_session: { value, agent,
        kind: value.startsWith('/') ? 'path' : 'id', source: 'herdr:' + (agent === 'agy' ? 'antigravity_cli' : agent) } };
      const nested = { ...caller, tokens: { hd_parent: 'origin' } };
      for (const target of kinds) {
        const same = target === agent;
        const route = (p = caller) => authorize(target, undefined, p);
        if (same) assert.equal(route(nested).grant.turn, undefined);
        else {
          assert.throws(() => route(), /user_request_required/);
          assert.throws(() => authorize(target, undefined, nested, task), /user_request_unconfirmed/);
        }
        const auth = authorize(target, undefined, caller, same ? undefined : task);
        assert.equal(auth.model, 'provider/' + target);
        assert.equal(!!auth.grant.turn, !same);
        const job = { ...auth, task, kind: target };
        const read = <T>() => Promise.resolve({ pane: caller } as T);
        await confirmGrant(job, read);
        await assert.rejects(confirmGrant(job, <T>() => Promise.resolve({ pane: parent } as T)), /authorization_changed/);
        await confirmGrant(job, read, true);
        if (same) await confirmGrant(job, read, true);
        else {
          // Session grant persists after first submission: follow-ups and retries succeed without re-authorizing.
          await confirmGrant(job, read, true);
          assert.equal(authorize(target, undefined, caller).model, 'provider/' + target);
        }
      }
    }
  } finally {
    process.env.PATH = oldPath;
  }
});

test('the delegated session marker survives native id/path representation changes', async () => {
  const { sessionMarker } = await import('../../../skills/agent-delegation/scripts/state.mts');
  const id = '12345678-aaaa-aaaa-bbbb-123456789012';
  const value = join(root, id + '.jsonl');
  const caller = { pane_id: 'caller', agent_session: { agent: 'claude', kind: 'path', value, source: 'herdr:claude' } };
  writeFileSync(value, JSON.stringify({ type: 'user', uuid: 'u', sessionId: id, parentUuid: null,
    message: { role: 'user', content: '请 Pi 用 provider/model 复核' } }) + '\n');
  assert.equal(once('pi', 'provider/model', caller).model, 'provider/model');
  sessionMarker('delegated', id).claim();
  assert.throws(() => once('pi', undefined, caller), /user_request_unconfirmed/);
  assert.equal(authorize('claude', undefined, caller).grant.turn, undefined);
});

test('unresolved Pi trust is noninteractive without overriding saved decisions', () => {
  assert.equal(piNeedsTrustFallback(), true);
  for (const value of [true, false]) {
    writeFileSync(join(root, 'trust.json'), JSON.stringify({ [root]: value }));
    assert.equal(piNeedsTrustFallback(), false);
  }
  writeFileSync(join(root, 'trust.json'), '{}');
  for (const value of ['always', 'never', 'ask']) {
    writeFileSync(join(root, 'settings.json'), JSON.stringify({ defaultProjectTrust: value }));
    assert.equal(piNeedsTrustFallback(), value === 'ask');
  }
});
