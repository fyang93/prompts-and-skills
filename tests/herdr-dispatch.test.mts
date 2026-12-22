// Exercise the launcher and its detached supervisor, never a live client.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const hd = join(import.meta.dirname, '../skills/herdr-delegation/scripts/herdr-delegate');

// Stop at the prompt boundary. The fake client reports blocked, never a reply.
const herdr = `#!/bin/sh
set -eu
echo "$1 $2" >> calls
case "$1 $2" in
  "pane current"|"pane get")
    if [ "$3" = child ]; then
      result='{"pane":{"tab_id":"tab","cwd":"'"$PWD"'","agent":true}}'
    else
      result=$(cat parent)
    fi ;;
  "tab create")
    result='{"tab":{"tab_id":"tab","workspace_id":"w","pane_count":1,"focused":false},
             "root_pane":{"pane_id":"child","tab_id":"tab","workspace_id":"w","focused":false,"cwd":"'"$PWD"'"}}' ;;
  "pane process-info")
    result='{"process_info":{"shell_pid":1,"foreground_process_group_id":2,
      "foreground_processes":[{"name":"claude"},{"name":"agy"}]}}' ;;
  "pane report-metadata"|"pane close") exit 0 ;;
  "agent start")
    echo "$3" > name
    echo "$5" > kind
    if [ -f next ]; then mv next turn.jsonl; fi
    result='{}' ;;
  "agent get"|"agent prompt")
    status=idle
    if [ "$2" = prompt ]; then status=blocked; echo "$4" >> prompts; fi
    result='{"agent":{"pane_id":"child","name":"'"$(cat name)"'","agent":"'"$(cat kind)"'",
      "cwd":"'"$PWD"'","agent_status":"'"$status"'","interactive_ready":true}}' ;;
  *) exit 1 ;;
esac
printf '{"result":%s}\\n' "$result"
`;

test('Pi-only CLI: both named runs reach prompt, ordinary runs and changed turns do not', t => {
  const home = mkdtempSync(join(tmpdir(), 'hd-cli-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = join(home, 'project');
  mkdirSync(cwd);
  writeFileSync(join(home, 'herdr'), herdr, { mode: 0o700 });
  const env = { HOME: home, PATH: home + ':' + process.env.PATH, HERDR_ENV: '1',
    HERDR_SOCKET_PATH: join(home, 'fake.sock'), HERDR_PANE_ID: 'parent' };
  const files = [home, cwd].map(dir => {
    mkdirSync(join(dir, '.agents'));
    return join(dir, '.agents/herdr-delegation.json');
  });
  const pi = '{"harnesses":{"pi":{}}}';
  for (const file of files) writeFileSync(file, pi);
  const path = join(cwd, 'turn.jsonl');
  writeFileSync(join(cwd, 'parent'), JSON.stringify({ pane: {
    pane_id: 'parent', tab_id: 'original', workspace_id: 'w',
    agent_session: { agent: 'pi', source: 'herdr:pi', kind: 'path', value: path },
  } }));
  const turn = (id: string, content = '这次请 Claude 和 agy 参加圆桌') =>
    JSON.stringify({ id, type: 'message', message: { role: 'user', content } }) + '\n';
  writeFileSync(path, turn('original'));
  function call(status: number, ...args: string[]) {
    const p = spawnSync(hd, args, { cwd, env, encoding: 'utf8', timeout: 15000 });
    assert.equal(p.status, status, p.stdout + p.stderr);
    return p.stdout;
  }
  const run = (kind: string, ...options: string[]) =>
    JSON.parse(call(1, 'run', '--kind', kind, '--task', 'review-' + kind, ...options));
  assert.match(call(0, '--help'), /run --user-requested --kind .*claude.*agy/);
  for (const kind of ['claude', 'agy']) {
    assert.equal(run(kind).reason, 'user_request_required');
    const result = run(kind, '--user-requested');
    assert.equal(result.reason, 'agent_blocked');
    assert.equal(result.cleanup, 'closed');
    assert.equal(run(kind).reason, 'user_request_required');
  }
  assert.equal(run('agy', '--user-requested').reason, 'authorization_spent');
  assert.equal(run('codex', '--user-requested').reason, 'user_request_unconfirmed');
  assert.equal(run('agy', '--user-requested', '--model', 'other').reason, 'model_not_allowed');
  assert.equal(JSON.parse(call(1, 'batch', '--user-requested', '--kind', 'agy', 'review')).reason, 'invalid_user_request');

  // Same words, different turn after startup: recheck the original evidence before prompt.
  writeFileSync(path, turn('before-replacement'));
  writeFileSync(join(cwd, 'next'), turn('replacement'));
  assert.equal(run('claude', '--user-requested').reason, 'authorization_changed');
  assert.equal(readFileSync(join(cwd, 'prompts'), 'utf8'), 'review-claude\nreview-agy\n');
  assert.equal(readFileSync(join(cwd, 'calls'), 'utf8').match(/tab create/g)?.length, 3);
  for (const file of files) assert.equal(readFileSync(file, 'utf8'), pi);

  // A fresh turn or a distinct requested task is not a replay.
  assert.equal(run('claude', '--user-requested').reason, 'agent_blocked');
  assert.equal(JSON.parse(call(1, 'run', '--kind', 'claude', '--user-requested', '--task', 'follow-up')).reason,
    'agent_blocked');

  for (const file of files) rmSync(file);
  for (const kind of ['claude', 'agy']) assert.equal(run(kind).reason, 'user_request_required');
  writeFileSync(path, turn('permit', 'hd permit --kind agy'));
  assert.equal(JSON.parse(call(1, 'permit', '--kind', 'agy')).reason, 'invalid_command');
  assert.equal(run('agy').reason, 'user_request_required');

  writeFileSync(files[0], '{"harnesses":{"pi":{},"claude":{},"agy":{}}}');
  writeFileSync(path, turn('one', '只请 Claude 审查'));
  assert.equal(run('claude').reason, 'user_request_required');
  assert.equal(run('agy').reason, 'user_request_required');
  assert.equal(run('agy', '--user-requested').reason, 'user_request_unconfirmed');
  assert.equal(run('claude', '--user-requested').reason, 'agent_blocked');
  const child = JSON.parse(readFileSync(join(cwd, 'parent'), 'utf8'));
  child.pane.tokens = { hd_parent: 'outer' };
  writeFileSync(join(cwd, 'parent'), JSON.stringify(child));
  writeFileSync(path, turn('delegated'));
  assert.doesNotMatch(call(0, '--help'), /--user-requested/);
  assert.equal(run('claude').reason, 'user_request_required');
  assert.equal(run('agy', '--user-requested').reason, 'user_request_unconfirmed');
  assert.equal(readFileSync(join(cwd, 'prompts'), 'utf8').split('\n').at(-2), 'review-claude');

  // Default routing follows the actual caller, even inside a cross-harness delegation.
  child.pane.agent = 'claude';
  child.pane.agent_session = { agent: 'claude', kind: 'id', source: 'herdr:claude',
    value: '00000000-0000-4000-8000-000000000123' };
  writeFileSync(join(cwd, 'parent'), JSON.stringify(child));
  assert.equal(JSON.parse(call(1, 'run', '--task', 'nested')).reason, 'agent_blocked');
  assert.equal(readFileSync(join(cwd, 'kind'), 'utf8').trim(), 'claude');
  assert.equal(run('pi').reason, 'user_request_required');
  assert.equal(run('agy').reason, 'user_request_required');
  assert.equal(run('pi', '--user-requested').reason, 'user_request_unconfirmed');
  const receipt = 'agent.pi.p0-' + 'a'.repeat(24) + '.' + 'b'.repeat(24);
  assert.equal(JSON.parse(call(1, 'ask', receipt, '--task', 'new turn')).reason, 'user_request_required');
  const tabs = readFileSync(join(cwd, 'calls'), 'utf8').match(/tab create/g)?.length;
  delete child.pane.agent_session;
  writeFileSync(join(cwd, 'parent'), JSON.stringify(child));
  assert.equal(JSON.parse(call(1, 'run', '--task', 'unknown')).status, 'unconfirmed');
  assert.equal(readFileSync(join(cwd, 'calls'), 'utf8').match(/tab create/g)?.length, tabs);
});
