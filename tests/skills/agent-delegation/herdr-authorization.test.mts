import assert from 'node:assert/strict';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

let root = '';
let home = '';
let cwd = '';
let global = '';
let local = '';
let path = '';
let parent: { pane_id: string; agent: string; tokens?: Record<string, string>;
  agent_session: { agent: string; kind: string; source: string; value: string } };
let authorize: typeof import('../../../skills/agent-delegation/scripts/config.mts').authorize;
let configuration: typeof import('../../../skills/agent-delegation/scripts/config.mts').configuration;
let confirmGrant: typeof import('../../../skills/agent-delegation/scripts/config.mts').confirmGrant;
let setSessionGrant: typeof import('../../../skills/agent-delegation/scripts/config.mts').setSessionGrant;
const revokeGrant = (kind: string, pane: typeof parent) => setSessionGrant(kind, pane, false);
let resourceHelp: typeof import('../../../skills/agent-delegation/scripts/config.mts').resourceHelp;
let piNeedsTrustFallback: typeof import('../../../skills/agent-delegation/scripts/config.mts').piNeedsTrustFallback;
let sessionMarker: typeof import('../../../skills/agent-delegation/scripts/state.mts').sessionMarker;

const once = (kind: string, model?: string, pane = parent) =>
  authorize(kind, model, pane, 'review');

before(async () => {
  root = join(tmpdir(), 'ad-auth-' + Math.random().toString(36).slice(2));
  home = join(root, 'home');
  cwd = join(root, 'repo');
  global = join(home, '.agents', 'agent-delegation.json');
  local = join(cwd, '.agents', 'agent-delegation.json');
  path = join(home, 'session.jsonl');
  mkdirSync(join(home, '.agents'), { recursive: true });
  mkdirSync(join(cwd, '.agents'), { recursive: true });
  mkdirSync(join(cwd, '.git'), { recursive: true });
  writeFileSync(join(cwd, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(path, '');
  process.env.HOME = home;
  process.chdir(cwd);
  ({ authorize, configuration, confirmGrant, setSessionGrant, resourceHelp, piNeedsTrustFallback } =
    await import('../../../skills/agent-delegation/scripts/config.mts'));
  ({ sessionMarker } = await import('../../../skills/agent-delegation/scripts/state.mts'));
});

beforeEach(() => {
  rmSync(global, { force: true });
  rmSync(local, { force: true });
  rmSync(join(home, '.agent-delegation'), { recursive: true, force: true });
  delete process.env.PI_CODING_AGENT_DIR;
  parent = { pane_id: 'p1', agent: 'pi', agent_session: { agent: 'pi', kind: 'path', source: 'herdr:pi', value: path } };
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

test('help offers --user-requested only for targets that accept it', async () => {
  const { nativeTargets } = await import('../../../skills/agent-delegation/scripts/parent.mts');
  const all = ['pi', ...nativeTargets];
  const options = (caller?: typeof parent) =>
    resourceHelp({}, caller).match(/run --user-requested --kind <([^>]+)>/)?.[1].split('|');
  assert.deepEqual(options(), all);
  for (const agent of all) {
    const caller = agent === 'pi' ? parent : { pane_id: 'p2', agent, agent_session: {
      agent, kind: 'id', source: 'herdr:' + (agent === 'agy' ? 'antigravity_cli' : agent),
      value: agent === 'opencode' ? 'ses_test' : '12345678-1234-4234-8234-123456789abc',
    } };
    const targets = options(caller);
    assert.deepEqual(targets, all.filter(kind => kind !== agent));
    for (const target of targets) assert.equal(once(target, undefined, caller).grant.cross, true);
    assert.throws(() => once(agent, undefined, caller), /invalid_user_request/);
  }
});

test('same-harness defaults freely; cross-harness needs --user-requested once and persists until revoked', async () => {
  const read = <T>() => Promise.resolve({ pane: parent } as T);
  assert.equal(authorize('pi', 'provider/fast', parent).model, 'provider/fast');
  assert.equal(authorize('pi', undefined, parent).grant.cross, undefined);
  assert.match(resourceHelp(configuration().harnesses, parent), /No model allowlist configured/);
  assert.match(resourceHelp(configuration().harnesses, parent), /revoke --kind NAME/);

  assert.throws(() => authorize('claude', undefined, parent), /user_request_required/);
  const first = once('claude', 'claude-sonnet-4-6');
  assert.equal(first.grant.cross, true);
  assert.equal(first.grant.issue, true);
  assert.equal(first.model, 'claude-sonnet-4-6');

  // Persist on submit.
  await confirmGrant({ ...first, kind: 'claude', task: 'review' }, read, true);

  // Subsequent calls reuse the session grant without --user-requested and allow model switching.
  assert.equal(authorize('claude', undefined, parent).grant.issue, undefined);
  assert.equal(authorize('claude', 'other', parent).model, 'other');
  assert.equal(once('claude', 'other').grant.issue, undefined);

  // Revoking removes the grant immediately; re-authorizing with --user-requested works on first try.
  assert.deepEqual(await revokeGrant('claude', parent), { status: 'revoked', kind: 'claude' });
  assert.deepEqual(await revokeGrant('claude', parent), { status: 'none', kind: 'claude' });
  assert.throws(() => authorize('claude', undefined, parent), /user_request_required/);
  assert.equal(once('claude', undefined).grant.issue, true);
});

test('revoke during an in-flight first authorization prevents launch and grant persistence', async () => {
  const read = <T>() => Promise.resolve({ pane: parent } as T);
  const first = once('claude', 'm1');
  assert.equal(first.grant.issue, true);
  assert.deepEqual(await revokeGrant('claude', parent), { status: 'none', kind: 'claude' });
  await assert.rejects(confirmGrant({ ...first, kind: 'claude', task: 'review' }, read, true), /authorization_changed/);
  assert.throws(() => authorize('claude', undefined, parent), /user_request_required/);
});

test('concurrent first submissions never revive a revoked generation', async () => {
  const jobs = Array.from({ length: 4 }, () => ({ ...once('claude'), kind: 'claude', task: 'review' }));
  const read = <T>() => Promise.resolve({ pane: parent } as T);
  const submissions = jobs.map(job => confirmGrant(job, read, true).catch(error => {
    assert.match(error.message, /authorization_changed/);
  }));
  await Promise.all([...submissions, revokeGrant('claude', parent)]);
  assert.throws(() => authorize('claude', undefined, parent), /user_request_required/);
  assert.equal(once('claude').grant.gen, 1);
});

test('root grants follow the live delegation tree, not a pane, turn, directory or sibling root', async () => {
  const makePi = (name: string) => {
    const value = join(home, name + '.jsonl');
    writeFileSync(value, '');
    return { ...parent, pane_id: name, agent_session: { ...parent.agent_session, value } };
  };
  const child = makePi('child'), grandchild = makePi('grandchild'), unrelated = makePi('other');
  const first = authorize('pi', undefined, parent);
  sessionMarker('delegated', child.agent_session.value).claim(first.grant.root);
  const second = authorize('pi', undefined, child);
  sessionMarker('delegated', grandchild.agent_session.value).claim(second.grant.root);
  assert.throws(() => once('claude', undefined, child), /root_grant_required/);
  for (const active of [true, false]) {
    await assert.rejects(setSessionGrant('claude', grandchild, active), /root_session_required/);
  }
  assert.deepEqual(await setSessionGrant('claude', parent, true), { status: 'granted', kind: 'claude' });
  assert.throws(() => authorize('claude', undefined, unrelated), /user_request_required/);
  assert.throws(() => authorize('agy', undefined, child), /root_grant_required/);
  const resumed = { ...grandchild, pane_id: 'after-wake', tokens: { hd_parent: 'new-pane' } };
  const read = <T>() => Promise.resolve({ pane: resumed } as T);
  const dispatch = () => ({ ...authorize('claude', 'sonnet', resumed), kind: 'claude', task: 'review' });
  const job = dispatch();
  await confirmGrant(job, read, true);
  assert.equal(once('claude', undefined, child).grant.issue, undefined);
  assert.equal(job.grant.root?.id, path);

  const other = join(home, 'other-project');
  mkdirSync(join(other, '.agents'), { recursive: true });
  writeFileSync(join(other, '.agents', 'agent-delegation.json'), '{"harnesses":{"claude":{"models":["opus"]}}}');
  process.chdir(other);
  try {
    assert.throws(dispatch, /model_not_allowed/);
    assert.equal(authorize('claude', undefined, child).model, 'opus');
    await revokeGrant('claude', parent);
    assert.throws(() => once('claude', 'opus', resumed), /root_grant_revoked/);
  } finally { process.chdir(cwd); }
  assert.throws(dispatch, /root_grant_revoked/);
  await setSessionGrant('claude', parent, true);
  await assert.rejects(confirmGrant(job, read, true), /authorization_changed/);
  await confirmGrant(dispatch(), read, true);
});

test('a native descendant uses the same grant record even for its own harness', async () => {
  const id = '00000000-0000-4000-8000-000000000123';
  const child = { pane_id: 'c', agent: 'claude',
    agent_session: { agent: 'claude', source: 'herdr:claude', kind: 'path', value: join(home, id + '.jsonl') } };
  const first = once('claude');
  await confirmGrant({ ...first, kind: 'claude', task: 'review' }, <T>() => Promise.resolve({ pane: parent } as T), true);
  sessionMarker('delegated', id).claim(first.grant.root);
  assert.equal(authorize('claude', undefined, child).grant.cross, undefined);
  writeFileSync(global, '{"harnesses":{"agy":{}}}');
  assert.equal(authorize('agy', undefined, child).grant.issue, undefined);
  await revokeGrant('agy', parent);
  assert.throws(() => authorize('agy', undefined, child), /root_grant_revoked/);
  await revokeGrant('claude', parent);
  assert.throws(() => authorize('claude', undefined, child), /root_grant_revoked/);
});

test('token-only and old empty markers never become independent roots', () => {
  const childWithToken = { ...parent, tokens: { hd_parent: 'outer' } };
  assert.equal(authorize('pi', undefined, childWithToken).grant.cross, undefined);
  assert.throws(() => once('agy', undefined, childWithToken), /delegation_root_unknown/);
  assert.throws(() => authorize('agy', undefined, childWithToken), /delegation_root_unknown/);
  assert.doesNotMatch(resourceHelp(configuration().harnesses, childWithToken), /--user-requested/);

  const markerSession = join(home, 'worker.jsonl');
  writeFileSync(markerSession, '');
  const childWithMarker = { ...parent, agent_session: { ...parent.agent_session, value: markerSession } };
  sessionMarker('delegated', markerSession).claim();
  assert.equal(authorize('pi', undefined, childWithMarker).grant.cross, undefined);
  assert.throws(() => once('agy', undefined, childWithMarker), /delegation_root_unknown/);
});

test('project config overrides global, global is fallback, first model is default', async () => {
  writeFileSync(global, JSON.stringify({
    harnesses: { pi: { models: ['p/a', 'p/b'] }, agy: { models: ['g1', 'g2'] } },
  }));
  writeFileSync(local, JSON.stringify({
    harnesses: { pi: { models: ['p/c', 'p/d'] } },
  }));
  const cfg = configuration();
  assert.deepEqual(cfg.harnesses.pi.models, ['p/c', 'p/d']);
  assert.deepEqual(cfg.harnesses.agy.models, ['g1', 'g2']);

  // First model is default when omitted.
  assert.equal(authorize('pi', undefined, parent).model, 'p/c');
  assert.equal(once('agy', undefined).model, 'g1');
  assert.throws(() => authorize('pi', 'p/a', parent), /model_not_allowed/);
  assert.throws(() => once('agy', 'other'), /model_not_allowed/);

  // Configured harness is pre-authorized for non-delegated sessions without --user-requested.
  assert.equal(authorize('agy', 'g1', parent).model, 'g1');
  assert.equal(authorize('agy', undefined, parent).model, 'g1');
  assert.equal(authorize('agy', undefined, parent).grant.issue, undefined);

  // A token without a verified root cannot bypass a possible root revocation.
  const childWithToken = { ...parent, tokens: { hd_parent: 'outer' } };
  assert.throws(() => authorize('agy', 'g1', childWithToken), /delegation_root_unknown/);
  assert.throws(() => once('agy', 'g1', childWithToken), /delegation_root_unknown/);

  // Revoking temporarily disables even a configured harness for the current session.
  assert.deepEqual(await revokeGrant('agy', parent), { status: 'revoked', kind: 'agy' });
  assert.throws(() => authorize('agy', 'g1', parent), /user_request_required/);
  assert.equal(once('agy', 'g1').grant.issue, true);

  // Empty project harness entry inherits global model allowlist.
  writeFileSync(local, JSON.stringify({ harnesses: { pi: {} } }));
  assert.deepEqual(configuration().harnesses.pi.models, ['p/a', 'p/b']);
});

test('revoke remains available with invalid configuration', async () => {
  await setSessionGrant('agy', parent, true);
  writeFileSync(local, '{');
  assert.equal((await revokeGrant('agy', parent)).status, 'revoked');
  writeFileSync(local, '{"harnesses":{"agy":{}}}');
  assert.throws(() => authorize('agy', undefined, parent), /user_request_required/);
});

test('typos and dangling symlinks are rejected', () => {
  writeFileSync(global, JSON.stringify({ harnesses: { claude: { model: ['x'] } } }));
  assert.throws(() => configuration(), /invalid_global_config/);
  writeFileSync(global, JSON.stringify({ harness: { pi: { models: ['p/a'] } } }));
  assert.throws(() => configuration(), /invalid_global_config/);
  rmSync(global);
  symlinkSync(join(root, 'missing.json'), local);
  assert.throws(() => configuration(), /invalid_project_config/);
});

test('symlinked config files work cleanly', () => {
  const real = join(root, 'dotfiles.json');
  writeFileSync(real, JSON.stringify({ harnesses: { pi: { models: ['p/only'] } } }));
  rmSync(local, { force: true });
  symlinkSync(real, local);
  assert.deepEqual(configuration().harnesses.pi.models, ['p/only']);
});

test('unresolved Pi trust is noninteractive without overriding saved decisions', () => {
  const dir = join(root, 'pi-agent');
  mkdirSync(dir, { recursive: true });
  process.env.PI_CODING_AGENT_DIR = dir;
  assert.equal(piNeedsTrustFallback(), true);
  writeFileSync(join(dir, 'settings.json'), '{"defaultProjectTrust":"never"}');
  assert.equal(piNeedsTrustFallback(), false);
  writeFileSync(join(dir, 'settings.json'), '{"defaultProjectTrust":"always"}');
  assert.equal(piNeedsTrustFallback(), false);
  writeFileSync(join(dir, 'settings.json'), '{}');
  writeFileSync(join(dir, 'trust.json'), JSON.stringify({ [cwd]: true }));
  assert.equal(piNeedsTrustFallback(), false);
});
