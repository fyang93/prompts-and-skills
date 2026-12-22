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
assert.equal(global, join(root, '.agents/herdr-delegation.json'));
assert.equal(local, join(project, '.agents/herdr-delegation.json'));
mkdirSync(join(root, '.agents'));
mkdirSync(join(project, '.agents'));

function turn(...messages: [string, string, string?][]) {
  writeFileSync(path, messages.map(([role, text, stopReason], i) => JSON.stringify({
    type: 'message', id: String(i + 1), parentId: String(i), message: { role, content: [{ type: 'text', text }], stopReason },
  }) + '\n').join(''));
}
beforeEach(() => {
  for (const file of [global, local, join(root, 'trust.json'), join(root, 'settings.json')]) rmSync(file, { force: true });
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

test('reject delegated parents, old turns, stale identifiers, and inferred models', () => {
  const issue = () => once('agy').grant?.turn;
  const first = issue();
  assert.throws(() => once('agy', undefined, { ...parent, tokens: { hd_parent: 'other' } }), /user_request_unconfirmed/);
  assert.throws(() => once('agy', 'gemini-fast'), /model_not_allowed/);
  turn(['user', '请 agy 审阅'], ['assistant', 'tool', 'toolUse'], ['user', '先暂停']);
  assert.throws(issue, /user_request_unconfirmed/);
  turn(['user', 'agy'], ['assistant', 'ok', 'stop'], ['user', 'legacy']);
  assert.throws(issue, /user_request_unconfirmed/);
  turn(['user', '使用 agy 检查 src/gemini-fast 和 main']);
  assert.throws(() => once('agy', 'main'), /model_not_allowed/);
  assert.throws(() => once('agy', 'src/gemini-fast'), /model_not_allowed/);
  turn(['user', 'Please use Claude and agy to review this']);
  assert.throws(() => once('claude', 'and'), /model_not_allowed/);
  for (const prompt of ['请 Claude 用 claude-sonnet-4-6 复核', 'Use claude-sonnet-4-6 with Claude.']) {
    turn(['user', prompt]);
    assert.equal(once('claude', 'claude-sonnet-4-6').model, 'claude-sonnet-4-6');
    assert.throws(() => once('claude', 'claude-sonnet-4'), /model_not_allowed/);
  }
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
  assert.throws(() => once('claude', 'gemini-fast'), /model_not_allowed/);
  turn(['user', 'Claude/agy --model gemini-fast']);
  assert.equal(once('agy', 'gemini-fast').model, 'gemini-fast');
  assert.throws(() => once('claude', 'gemini-fast'), /model_not_allowed/);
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
      assert.throws(() => once(kind, 'other'), /model_not_allowed/);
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
        else await assert.rejects(confirmGrant(job, read, true), /authorization_spent/);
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
