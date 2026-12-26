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
  return { cwd, catalog, call, reject };
}

test('help and the removed config command do not probe models or imply preauthorization', t => {
  const { cwd, call, reject } = fixture(t);
  const help = call(0, '--help');
  assert.match(help, /--model ID.*provider\/id/);
  assert.match(help, /delegate run --async --task "[^"]+"/);
  assert.match(help, /delegate batch --async "[^"]+" "[^"]+"/);
  assert.match(help, /delegate ask --async RECEIPT --task "[^"]+"/);
  assert.match(help, /delegate collect --async RECEIPT/);
  assert.match(help, /delegate collect RECEIPT/);
  assert.match(help, /--thinking/);
  assert.doesNotMatch(help, /allowlist|configure\.md|pre-authorized/);
  assert.equal(reject('config'), 'invalid_command');
  assert.ok(!existsSync(join(cwd, 'probes')));
});

test('explicit Pi selections must match the live catalogue before creating a tab', t => {
  const { cwd, catalog, reject } = fixture(t);
  const run = (id: string) => reject('run', '--task', 'test', '--model', id);
  assert.equal(run('new/a'), 'pi_model_list_unavailable');
  catalog('No models available. Please log in.\n');
  assert.equal(run('new/a'), 'exact_pi_model_required');
  catalog('new a-plus 32K 8K yes yes\n');
  for (const id of ['new/a', 'a-plus', 'old/a-plus', 'provider/model']) {
    assert.equal(run(id), 'exact_pi_model_required');
  }
  assert.equal(readFileSync(join(cwd, 'probes'), 'utf8'), 'list\n'.repeat(6));
});

test('invalid thinking and raw model overrides fail without probing Pi', t => {
  const { cwd, reject } = fixture(t);
  const run = (...args: string[]) => reject('run', '--task', 'test', ...args);
  assert.equal(run('--thinking', 'bogus'), 'invalid_thinking');
  assert.equal(run('--thinking', 'high', '--thinking', 'low'), 'invalid_thinking');
  assert.equal(run('--thinking', 'high', '--', '--thinking', 'low'), 'invalid_thinking');
  assert.equal(run('--', '--thinking', 'bogus'), 'invalid_thinking');
  assert.equal(run('--', '--model', 'new/a'), 'invalid_pi_option');
  assert.ok(!existsSync(join(cwd, 'probes')));
  assert.equal(run('--', '--models', 'new/a'), 'invalid_pi_option');
});
