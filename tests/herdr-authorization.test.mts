// node --test tests/herdr-authorization.test.mts (isolated; never launches an agent)
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';

const root = mkdtempSync(join(tmpdir(), 'hd-auth-'));
const project = join(root, 'project');
const original = process.cwd();
const path = join(root, 'turn.jsonl');
const parent = { pane_id: 'w:p1', agent_session: { agent: 'pi', source: 'herdr:pi', kind: 'path', value: path } };
process.env.HOME = root;
process.env.PI_CODING_AGENT_DIR = root;
mkdirSync(project);
process.chdir(project);
after(() => { process.chdir(original); rmSync(root, { recursive: true, force: true }); });

const { authorize, configuration, piNeedsTrustFallback, resourceHelp, sessionPermission } =
  await import('../skills/herdr-delegation/scripts/config.mts');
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
  turn(['user', '让 Gemini 和 Claude 独立验收'], ['assistant', 'opencode', 'toolUse'],
    ['toolResult', 'codex'], ['user', 'gemini用agy']);
});

// Passing true models a parent that has already judged the user's intent.
const once = (kind: string, model?: string, pane: Parameters<typeof authorize>[2] = parent) =>
  authorize(kind, model, pane, true);

test('implicit Pi policy: separate explicit runs, no durable grant or tool-derived names', () => {
  writeFileSync(global, '{"trustedProjects":{}}');
  const { harnesses, implicit } = configuration();
  assert.match(resourceHelp(harnesses, implicit), /--user-requested.*claude.*agy/);
  for (const kind of ['agy', 'claude']) {
    assert.equal(once(kind).grant?.pane, parent.pane_id);
    assert.throws(() => authorize(kind), /target_disabled/);
  }
  for (const kind of ['codex', 'opencode']) assert.throws(() => once(kind), /user_request_unconfirmed/);
  assert.deepEqual(Object.keys(configuration().harnesses), ['pi']);
});

test('reject delegated parents, old turns, stale identifiers, and inferred models', () => {
  const issue = () => once('agy').grant?.turn;
  const first = issue();
  assert.throws(() => once('agy', undefined, { ...parent, tokens: { hd_parent: 'other' } }), /user_request_unconfirmed/);
  assert.throws(() => once('agy', 'gemini-fast'), /model_not_allowed/);
  turn(['user', 'agy'], ['assistant', 'ok', 'stop'], ['user', 'legacy']);
  assert.throws(issue, /user_request_unconfirmed/);
  turn(['user', '使用 agy 检查 src/gemini-fast 和 main']);
  assert.throws(() => once('agy', 'main'), /model_not_allowed/);
  assert.throws(() => once('agy', 'src/gemini-fast'), /model_not_allowed/);
  turn(['user', 'Please use Claude and agy to review this']);
  assert.throws(() => once('claude', 'and'), /model_not_allowed/);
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
    assert.throws(() => authorize('claude', undefined, parent), /target_disabled/);
    assert.throws(() => sessionPermission(parent, 'claude', 'permit'), /user_request_unconfirmed/);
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
      assert.throws(() => authorize(kind, undefined, parent), /target_disabled/);
    }
    assert.throws(() => once('codex'), /user_request_unconfirmed/);
  }
  for (const text of ['src/claude', 'claude/README.md', 'notclaude/agy', 'provider/claude/agy',
    'user@claude', 'provider:claude']) {
    turn(['user', text]);
    assert.throws(() => once('claude'), /user_request_unconfirmed/);
  }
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
    assert.throws(() => authorize('claude', undefined, parent), /target_disabled/);
    assert.throws(() => sessionPermission(parent, 'claude', 'permit'), /user_request_unconfirmed/);
  }
  turn(['user', 'hd permit --kind claude']);
  assert.throws(() => sessionPermission(parent, 'claude', 'permit', 'other'), /user_request_unconfirmed/);
  turn(['user', 'hd permit --kind claude'], ['user', '等一下']);
  assert.throws(() => sessionPermission(parent, 'claude', 'permit'), /user_request_unconfirmed/);
});

test('explicit session consent survives turns but not revocation, branch changes or a different parent', () => {
  const issue = (p = parent) => authorize('agy', undefined, p, false);
  const consent: [string, string] = ['user', 'hd permit --kind agy --model gemini-fast'];
  turn(consent);
  assert.throws(() => issue(), /target_disabled/);
  sessionPermission(parent, 'agy', 'permit', 'gemini-fast');
  turn(consent, ['assistant', 'ok', 'stop'], ['user', '继续']);
  assert.equal(issue().model, 'gemini-fast');
  assert.throws(() => authorize('agy', 'other', parent, false), /model_not_allowed/);
  assert.throws(() => issue({ ...parent, pane_id: 'w:p2' }), /target_disabled/);
  assert.throws(() => issue({ ...parent, agent_session: { ...parent.agent_session, value: path + '.other' } }), /target_disabled/);
  writeFileSync(local, '{"harnesses":{"pi":{}}}');
  assert.throws(() => issue(), /target_disabled/);
  rmSync(local);
  turn(['user', '另一分支 agy gemini-fast']);
  assert.throws(() => issue(), /user_request_unconfirmed/);
  turn(consent, ['assistant', 'ok', 'stop'], ['user', 'hd revoke --kind agy'], ['user', '继续']);
  assert.throws(() => issue(), /user_request_unconfirmed/);
  turn(consent, ['assistant', 'ok', 'stop'], ['user', '撤销 agy']);
  sessionPermission(parent, 'agy', 'revoke');
  assert.throws(() => issue(), /target_disabled/);
});

test('long parent sessions do not relax the full native transcript limit', async () => {
  const { bounded } = await import('../skills/herdr-delegation/scripts/transcripts.mts');
  writeFileSync(path, JSON.stringify({ old: '旧'.repeat(3_000_000) }) + '\n' + readFileSync(path, 'utf8'));
  assert.ok(once('claude').grant);
  assert.throws(() => bounded(path), /session_unconfirmed/);
});

test('configured limits, explicit exclusions and pending project approval take precedence', () => {
  writeFileSync(global, '{"harnesses":{"pi":{},"agy":{"models":["only"]}}}');
  assert.equal(authorize('agy', undefined, parent).model, 'only');
  assert.throws(() => authorize('agy', 'other', parent), /model_not_allowed/);
  assert.throws(() => once('claude'), /target_disabled/);
  writeFileSync(local, '{"harnesses":{"pi":{}}}');
  assert.throws(() => authorize('agy', undefined, parent), /target_disabled/);
  writeFileSync(local, '{"harnesses":{"claude":{}}}');
  assert.throws(() => once('claude'), /project_approval_required/);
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
