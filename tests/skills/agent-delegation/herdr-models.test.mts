import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

const cli = join(import.meta.dirname, '../../../skills/agent-delegation/scripts/delegate');

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'ad-models-'));
  const cwd = join(home, 'project');
  mkdirSync(cwd);
  const env = { HOME: home, PATH: home + ':' + process.env.PATH, HERDR_ENV: '1',
    HERDR_SOCKET_PATH: join(home, 'fake.sock'), HERDR_PANE_ID: 'parent' };
  writeFileSync(join(home, 'herdr'), `#!/bin/sh
if [ "$1 $2" = "pane current" ]; then
  echo '{"result":{"pane":{"pane_id":"parent","tab_id":"t","workspace_id":"w","agent_session":{"agent":"pi","source":"herdr:pi","kind":"path","value":"/tmp/parent.jsonl"}}}}'
else
  echo "$*" >> launched
  exit 1
fi
`, { mode: 0o700 });
  writeFileSync(join(home, 'pi'), `#!/bin/sh
[ "$*" = "--no-extensions --list-models" ] || exit 1
echo list >> probes
echo 'Warning: No models match pattern "old/m"' >&2
echo 'provider model context max-out thinking images'
cat catalog
`, { mode: 0o700 });
  const policy = (dir: string, models?: string[]) => {
    mkdirSync(join(dir, '.agents'), { recursive: true });
    writeFileSync(join(dir, '.agents/agent-delegation.json'), JSON.stringify({ harnesses: { pi: { models } } }));
  };
  function call(code: number, ...args: string[]) {
    const result = spawnSync(cli, args, { encoding: 'utf8', env, cwd, timeout: 10000 });
    assert.equal(result.status, code, result.stdout + result.stderr);
    assert.doesNotMatch(result.stderr, /No models match/);
    return result.stdout;
  }
  const reject = (...args: string[]) => JSON.parse(call(1, ...args)).reason;
  const catalog = (rows: string) => writeFileSync(join(cwd, 'catalog'), rows);
  t.after(() => {
    try { assert.ok(!existsSync(join(cwd, 'launched'))); }
    finally { rmSync(home, { recursive: true, force: true }); }
  });
  return { home, cwd, policy, catalog, call, reject };
}

test('config and help show live exact matches in policy order, not stale providers or fuzzy IDs', t => {
  const { home, cwd, policy, catalog, call, reject } = fixture(t);
  policy(home, ['other/fallback']);
  policy(cwd, ['old/m', 'new/m', 'new/z', 'new/a', 'provider/model']);
  catalog('new a 32K 8K yes yes\nnew m-plus 32K 8K yes no\nnew z 32K 8K yes yes\nother fallback 8K 1K no no\n');
  const active = () => JSON.parse(call(0, 'config')).harnesses.pi.models;
  assert.deepEqual(active(), ['new/z', 'new/a']);
  const help = call(0, '--help');
  assert.match(help, /--thinking/);
  assert.match(help, /new\/z, new\/a/);
  assert.doesNotMatch(help, /old\/m|new\/m|other\/fallback/);
  assert.equal(reject('run', '--model', 'other/fallback', '--task', 'test'), 'model_not_allowed');
  assert.equal(reject('run', '--model', 'old/m', '--task', 'test'), 'exact_pi_model_required');

  catalog('other fallback 8K 1K no no\n');
  assert.deepEqual(active(), []);
  const empty = call(0, '--help');
  assert.match(empty, /no available/i);
  assert.doesNotMatch(empty, /No model allowlist|old\/m|other\/fallback/);
  assert.equal(reject('batch', 'a', 'b'), 'no_available_pi_models');
  // Only an omitted project list inherits the global list.
  policy(cwd);
  assert.deepEqual(active(), ['other/fallback']);
  catalog('old m 32K 8K yes yes\n');
  assert.deepEqual(active(), []);
});

test('model discovery failures and invalid thinking fail before creating a tab', t => {
  const { cwd, policy, catalog, call, reject } = fixture(t);
  assert.match(call(0, '--help'), /--thinking/);
  const run = (...args: string[]) => reject('run', '--task', 'test', ...args);
  assert.equal(run('--thinking', 'bogus'), 'invalid_thinking');
  assert.equal(run('--thinking', 'high', '--thinking', 'low'), 'invalid_thinking');
  assert.equal(run('--thinking', 'high', '--', '--thinking', 'low'), 'invalid_thinking');
  assert.equal(run('--', '--thinking', 'bogus'), 'invalid_thinking');
  assert.equal(run('--', '--model', 'new/a'), 'invalid_pi_option');
  assert.ok(!existsSync(join(cwd, 'probes')));
  policy(cwd, ['new/a']);
  assert.match(call(0, '--help'), /pi_model_list_unavailable/);
  assert.equal(run(), 'pi_model_list_unavailable');
  catalog('No models available. Please log in.\n');
  assert.equal(run(), 'no_available_pi_models');
  policy(cwd);
  catalog('new a-plus 32K 8K yes yes\n');
  assert.equal(run('--model', 'new/a'), 'exact_pi_model_required');
  assert.equal(readFileSync(join(cwd, 'probes'), 'utf8'), 'list\nlist\nlist\nlist\n');
});
