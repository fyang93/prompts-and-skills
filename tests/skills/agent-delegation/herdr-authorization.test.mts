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
let revokeGrant: typeof import('../../../skills/agent-delegation/scripts/config.mts').revokeGrant;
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
  ({ authorize, configuration, confirmGrant, revokeGrant, resourceHelp, piNeedsTrustFallback } =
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
  assert.deepEqual(revokeGrant('claude', parent), { status: 'revoked', kind: 'claude' });
  assert.deepEqual(revokeGrant('claude', parent), { status: 'none', kind: 'claude' });
  assert.throws(() => authorize('claude', undefined, parent), /user_request_required/);
  assert.equal(once('claude', undefined).grant.issue, true);
});

test('revoke during an in-flight first authorization prevents launch and grant persistence', async () => {
  const read = <T>() => Promise.resolve({ pane: parent } as T);
  const first = once('claude', 'm1');
  assert.equal(first.grant.issue, true);
  assert.deepEqual(revokeGrant('claude', parent), { status: 'none', kind: 'claude' });
  await assert.rejects(confirmGrant({ ...first, kind: 'claude', task: 'review' }, read, true), /authorization_changed/);
  assert.throws(() => authorize('claude', undefined, parent), /user_request_required/);
});

test('delegated children can re-delegate same harness but cannot attest cross-harness', () => {
  const childWithToken = { ...parent, tokens: { hd_parent: 'outer' } };
  assert.equal(authorize('pi', undefined, childWithToken).grant.cross, undefined);
  assert.throws(() => once('agy', undefined, childWithToken), /user_request_unconfirmed/);
  assert.throws(() => authorize('agy', undefined, childWithToken), /user_request_required/);
  assert.doesNotMatch(resourceHelp(configuration().harnesses, childWithToken), /--user-requested/);

  const markerSession = join(home, 'worker.jsonl');
  writeFileSync(markerSession, '');
  const childWithMarker = { ...parent, agent_session: { ...parent.agent_session, value: markerSession } };
  sessionMarker('delegated', markerSession).claim();
  assert.equal(authorize('pi', undefined, childWithMarker).grant.cross, undefined);
  assert.throws(() => once('agy', undefined, childWithMarker), /user_request_unconfirmed/);
});

test('project config overrides global, global is fallback, first model is default', () => {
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

  // Delegated children still cannot cross-harness delegate even for configured harnesses.
  const childWithToken = { ...parent, tokens: { hd_parent: 'outer' } };
  assert.throws(() => authorize('agy', 'g1', childWithToken), /user_request_required/);
  assert.throws(() => once('agy', 'g1', childWithToken), /user_request_unconfirmed/);

  // Revoking temporarily disables even a configured harness for the current session.
  assert.deepEqual(revokeGrant('agy', parent), { status: 'none', kind: 'agy' });
  assert.throws(() => authorize('agy', 'g1', parent), /user_request_required/);
  assert.equal(once('agy', 'g1').grant.issue, true);

  // Empty project harness entry inherits global model allowlist.
  writeFileSync(local, JSON.stringify({ harnesses: { pi: {} } }));
  assert.deepEqual(configuration().harnesses.pi.models, ['p/a', 'p/b']);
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
