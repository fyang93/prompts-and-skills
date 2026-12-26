// Exercise the launcher and its detached supervisor, never a live client.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const hd = join(import.meta.dirname, '../../../skills/agent-delegation/scripts/delegate');

// Exercise the actual launcher script against a blocked, offline TUI.
const herdr = `#!/bin/sh
set -eu
echo "$1 $2" >> calls
case "$1 $2" in
  "pane current"|"pane get")
    if [ "$3" = child ]; then
      focused=false
      if [ -f visited ]; then focused=true; fi
      live=''
      if [ -f running ]; then live=',"agent":"claude"'; fi
      result='{"pane":{"tab_id":"tab","workspace_id":"w","terminal_id":"term","cwd":"'"$PWD"'","focused":'"$focused$live"'}}'
    else
      result=$(cat parent)
    fi ;;
  "tab create")
    rm -f running
    result='{"tab":{"tab_id":"tab","workspace_id":"w","pane_count":1,"focused":false},
             "root_pane":{"pane_id":"child","terminal_id":"term","tab_id":"tab","workspace_id":"w","focused":false,"cwd":"'"$PWD"'"}}' ;;
  "pane process-info")
    pid=1; if [ -f running ]; then pid=$(cat running); fi
    result='{"process_info":{"shell_pid":1,"foreground_process_group_id":'"$pid"',
      "foreground_processes":[{"name":"claude"},{"name":"agy"}]}}' ;;
  "pane report-metadata")
    if [ -f next ]; then mv next turn.jsonl; fi
    exit 0 ;;
  "pane close") rm -f running; exit 0 ;;
  "pane run")
    /bin/sh "\${4#*bin/sh }"
    exit 0 ;;
  "agent list") result='{"agents":[]}' ;;
  "agent get")
    if [ -f agent ]; then
      result=$(cat agent)
    else
      result='{"agent":{"pane_id":"child","agent":"'"$(cat kind)"'",
        "cwd":"'"$PWD"'","agent_status":"blocked"}}'
    fi ;;
  *) exit 1 ;;
esac
printf '{"result":%s}\\n' "$result"
`;

async function fixture(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'hd-cli-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = join(home, 'project');
  mkdirSync(cwd);
  writeFileSync(join(home, 'herdr'), herdr, { mode: 0o700 });
  mkdirSync(join(home, '.config/herdr'), { recursive: true });
  const env = { HOME: home, PATH: home + ':' + process.env.PATH, HERDR_ENV: '1',
    HERDR_SOCKET_PATH: join(home, '.config/herdr/fake.sock'), HERDR_PANE_ID: 'parent' };
  for (const kind of ['agy', 'claude']) writeFileSync(join(home, kind),
    '#!/bin/sh\necho $$ >running\necho ' + kind + ' >kind\n' +
    'echo "${CLAUDE_CODE_DISABLE_BACKGROUND_TASKS-unset}" >background-policy\n' +
    'for task; do :; done\nprintf "%s\\n" "$task" >>prompts\n',
    { mode: 0o700 });
  let subscription: 'ok' | 'visited' | 'lost' = 'ok';
  const socket = createServer(client => client.once('data', () => {
    if (subscription === 'lost') return client.end();
    client.write('{"result":{"type":"subscription_started"}}\n');
    if (subscription === 'visited') {
      for (const pane_id of ['child', 'parent']) {
        client.write(JSON.stringify({ event: 'pane_focused', data: { pane_id } }) + '\n');
      }
    }
  }));
  socket.listen(env.HERDR_SOCKET_PATH);
  await once(socket, 'listening');
  t.after(() => { socket.close(); });
  // Leftover files in both locations must be ignored, not edited or treated as grants.
  const files = [home, cwd].map(dir => {
    mkdirSync(join(dir, '.agents'));
    return join(dir, '.agents/agent-delegation.json');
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
    return new Promise<string>((resolve, reject) => {
      execFile(hd, args, { cwd, env, encoding: 'utf8', timeout: 15000 }, (error, stdout, stderr) => {
        if ((error?.code ?? 0) !== status) reject(Error(stdout + stderr));
        else resolve(stdout);
      });
    });
  }
  const run = async (kind: string, ...options: string[]) =>
    JSON.parse(await call(1, 'run', '--kind', kind, '--task', 'review-' + kind, ...options));
  return { home, cwd, path, files, pi, call, run, turn, subscribe: (value: typeof subscription) => { subscription = value; } };
}

test('Pi-only CLI: both named runs reach prompt, ordinary runs and changed turns do not', async t => {
  const { home, cwd, path, files, pi, call, run, turn, subscribe } = await fixture(t);
  // A test client must never start the installed app server.
  writeFileSync(join(home, 'codex'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const help = await call(0, '--help');
  assert.match(help, /delegate run --async --user-requested --kind NAME --task "[^"]+"/);
  assert.match(help, /One-shot Claude: .*stop at timeout/);
  for (const kind of ['claude', 'agy']) {
    assert.equal((await run(kind)).reason, 'user_request_required');
    const result = await run(kind, '--user-requested');
    assert.equal(result.reason, 'agent_blocked');
    assert.equal(result.cleanup, 'kept');
    assert.equal(readFileSync(join(cwd, 'background-policy'), 'utf8').trim(), kind === 'claude' ? '1' : 'unset');
    // Session grant persists after first authorized submission.
    assert.equal((await run(kind)).reason, 'agent_blocked');
  }
  assert.equal((await run('agy', '--user-requested')).reason, 'agent_blocked');
  assert.equal((await run('codex', '--user-requested')).reason, 'submission_unconfirmed');
  assert.equal((await run('agy', '--user-requested', '--model', 'other')).reason, 'agent_blocked');
  assert.equal(JSON.parse(await call(1, 'batch', '--user-requested', '--kind', 'agy', 'review')).reason, 'invalid_user_request');

  // Revoking via the real `revoke` command clears the session grant immediately.
  for (const kind of ['claude', 'agy']) {
    assert.deepEqual(JSON.parse(await call(0, 'revoke', '--kind', kind)), { status: 'revoked', kind });
    assert.equal((await run(kind)).reason, 'user_request_required');
  }

  // A new user turn during startup does not invalidate an authorized run.
  writeFileSync(path, turn('before-replacement'));
  writeFileSync(join(cwd, 'next'), turn('replacement'));
  assert.equal((await run('claude', '--user-requested')).reason, 'agent_blocked');
  assert.equal(readFileSync(join(cwd, 'prompts'), 'utf8'),
    'review-claude\nreview-claude\nreview-agy\nreview-agy\nreview-agy\nreview-agy\nreview-claude\n');
  assert.equal(readFileSync(join(cwd, 'calls'), 'utf8').match(/tab create/g)?.length, 8);
  for (const file of files) assert.equal(readFileSync(file, 'utf8'), pi);

  // A retained Claude session keeps its native background tools.
  assert.equal((await run('claude', '--keep')).reason, 'agent_blocked');
  assert.equal(readFileSync(join(cwd, 'background-policy'), 'utf8').trim(), 'unset');

  // A fresh turn or a distinct requested task continues to work.
  assert.equal((await run('claude', '--user-requested')).reason, 'agent_blocked');
  assert.equal(JSON.parse(await call(1, 'run', '--kind', 'claude', '--user-requested', '--task', 'follow-up')).reason,
    'agent_blocked');

  // Neither a user turn nor a file grants permission.
  for (const kind of ['claude', 'agy']) {
    await call(0, 'revoke', '--kind', kind);
    assert.equal((await run(kind)).reason, 'user_request_required');
  }
  for (const file of files) rmSync(file);
  for (const kind of ['claude', 'agy']) assert.equal((await run(kind)).reason, 'user_request_required');
  writeFileSync(path, turn('permit', 'hd permit --kind agy'));
  assert.equal(JSON.parse(await call(1, 'permit', '--kind', 'agy')).reason, 'invalid_command');
  assert.equal((await run('agy')).reason, 'user_request_required');

  writeFileSync(files[0], '{"harnesses":{"pi":{},"claude":{},"agy":{}}}');
  writeFileSync(path, turn('one', '只请 Claude 审查'));
  // Earlier revoke in this same session still blocks until re-authorized.
  assert.equal((await run('claude')).reason, 'user_request_required');
  assert.equal((await run('agy')).reason, 'user_request_required');
  // A fresh session must also register an explicit request.
  const freshPath = join(cwd, 'turn-fresh.jsonl');
  writeFileSync(freshPath, turn('fresh'));
  const origParent = JSON.parse(readFileSync(join(cwd, 'parent'), 'utf8'));
  const freshParent = { pane: { ...origParent.pane, agent_session: { ...origParent.pane.agent_session, value: freshPath } } };
  writeFileSync(join(cwd, 'parent'), JSON.stringify(freshParent));
  assert.equal((await run('claude')).reason, 'user_request_required');
  assert.equal((await run('agy')).reason, 'user_request_required');
  writeFileSync(join(cwd, 'parent'), JSON.stringify(origParent));
  assert.equal((await run('agy', '--user-requested')).reason, 'agent_blocked');
  assert.equal((await run('claude', '--user-requested')).reason, 'agent_blocked');
  const calls = () => readFileSync(join(cwd, 'calls'), 'utf8').match(/tab create/g)?.length;
  const started = calls();
  assert.match(help, /grant --kind NAME/);
  assert.deepEqual(JSON.parse(await call(0, 'grant', '--kind', 'codex')), { status: 'granted', kind: 'codex' });
  assert.equal(JSON.parse(await call(1, 'grant', '--kind', 'other')).reason, 'interactive_adapter_required');
  assert.equal(JSON.parse(await call(1, 'grant', '--kind', 'claude', '--task', 'x')).reason, 'invalid_grant');
  assert.equal(JSON.parse(await call(1, 'grant', '--kind', 'claude', '--model', 'sonnet')).reason, 'invalid_grant');
  assert.equal(calls(), started);
  assert.equal((await run('codex')).reason, 'submission_unconfirmed');
  assert.equal(calls(), started! + 1);
  const child = JSON.parse(readFileSync(join(cwd, 'parent'), 'utf8'));
  child.pane.tokens = { hd_parent: 'outer' };
  writeFileSync(join(cwd, 'parent'), JSON.stringify(child));
  writeFileSync(path, turn('delegated'));
  const workerHelp = await call(0, '--help');
  assert.doesNotMatch(workerHelp, /--user-requested|grant --kind|revoke --kind|delegate (?:run|batch|ask|collect) --async/);
  assert.match(workerHelp, /delegate run --task "[^"]+"/);
  assert.match(workerHelp, /delegate collect RECEIPT/);
  assert.match(workerHelp, /report pending/i);
  for (const command of ['grant', 'revoke']) {
    assert.equal(JSON.parse(await call(1, command, '--kind', 'agy')).reason, 'root_session_required');
  }
  assert.equal((await run('claude')).reason, 'delegation_root_unknown');
  assert.equal((await run('agy', '--user-requested')).reason, 'delegation_root_unknown');
  assert.equal(readFileSync(join(cwd, 'prompts'), 'utf8').split('\n').at(-2), 'review-claude');

  // Default routing follows the actual caller, even inside a cross-harness delegation.
  child.pane.agent = 'claude';
  child.pane.agent_session = { agent: 'claude', kind: 'id', source: 'herdr:claude',
    value: '00000000-0000-4000-8000-000000000123' };
  writeFileSync(join(cwd, 'parent'), JSON.stringify(child));
  assert.equal(JSON.parse(await call(1, 'run', '--task', 'nested')).reason, 'agent_blocked');
  assert.equal(readFileSync(join(cwd, 'kind'), 'utf8').trim(), 'claude');

  // A user visiting a non-Pi tab during startup may be composing a draft.
  writeFileSync(join(cwd, 'visited'), '');
  const before = readFileSync(join(cwd, 'calls'), 'utf8');
  const takeover = JSON.parse(await call(1, 'run', '--task', 'do not inject'));
  assert.equal(takeover.reason, 'user_active');
  assert.equal(takeover.cleanup, 'kept');
  assert.doesNotMatch(readFileSync(join(cwd, 'calls'), 'utf8').slice(before.length), /agent prompt|pane run|pane close/);
  rmSync(join(cwd, 'visited'));
  // No focused snapshot: a visit between polls must still prevent launch and rollback.
  subscribe('visited');
  assert.equal(JSON.parse(await call(1, 'run', '--task', 'missed visit')).reason, 'user_active');
  const afterVisit = readFileSync(join(cwd, 'calls'), 'utf8');
  assert.doesNotMatch(afterVisit.slice(before.length), /agent prompt|pane run|pane close/);
  subscribe('lost');
  assert.equal(JSON.parse(await call(1, 'run', '--task', 'no observation')).reason, 'focus_unavailable');
  assert.doesNotMatch(readFileSync(join(cwd, 'calls'), 'utf8').slice(afterVisit.length), /tab create/);
  assert.equal((await run('pi')).reason, 'delegation_root_unknown');
  assert.equal((await run('agy')).reason, 'delegation_root_unknown');
  assert.equal((await run('pi', '--user-requested')).reason, 'delegation_root_unknown');
  const receipt = 'agent.pi.p0-' + 'a'.repeat(24) + '.' + 'b'.repeat(24);
  assert.equal(JSON.parse(await call(1, 'ask', receipt, '--task', 'new turn')).reason, 'delegation_root_unknown');
  const tabs = readFileSync(join(cwd, 'calls'), 'utf8').match(/tab create/g)?.length;
  delete child.pane.agent_session;
  writeFileSync(join(cwd, 'parent'), JSON.stringify(child));
  assert.equal(JSON.parse(await call(1, 'run', '--task', 'unknown')).status, 'unconfirmed');
  assert.equal(readFileSync(join(cwd, 'calls'), 'utf8').match(/tab create/g)?.length, tabs);
});

test('agy: live pool check precedes tab and ask spend; private runtime diagnostic binds the new turn', async t => {
  const { home, cwd, call, run } = await fixture(t);
  const root = join(home, '.gemini/antigravity-cli');
  const session = '12345678-1234-4234-8234-123456789012';
  const logDir = join(root, 'brain', session, '.system_generated/logs');
  mkdirSync(logDir, { recursive: true });
  writeFileSync(join(root, 'settings.json'), JSON.stringify({ model: 'Gemini Helium (Medium)' }));
  const resetAt = new Date(Date.now() + 600_000).toISOString();
  function usage(remaining: number, reset = resetAt) {
    const buckets = [{ id: 'gemini-5h', window: '5h', remaining_fraction: remaining, reset_time: reset }];
    writeFileSync(join(cwd, 'usage'), JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ buckets }] } } }));
  }
  const tabs = () => readFileSync(join(cwd, 'calls'), 'utf8').match(/tab create/g)?.length ?? 0;
  const model = 'gemini-helium-medium';
  writeFileSync(join(home, 'agy'), `#!/usr/bin/env node
const fs = require('fs'), args = process.argv.slice(2);
if (args[0] === 'usage') {
  console.log(fs.readFileSync('usage','utf8'));
  process.exit(0);
}
const id = '${session}', path = '${logDir}/transcript_full.jsonl';
const log = args[args.indexOf('--log-file')+1];
fs.writeFileSync('running', String(process.pid));
fs.writeFileSync('agent', JSON.stringify({agent:{agent:'agy',pane_id:'child',cwd:process.cwd(),agent_status:'idle',
  agent_session:{kind:'id',agent:'agy',source:'herdr:antigravity_cli',value:id}}}));
const resumed = args.includes('--conversation');
const row = step => fs.appendFileSync(path, JSON.stringify({...step,status:'DONE'})+'\\n');
row({type:'USER_INPUT',source:'USER_EXPLICIT',step_index:resumed?3:1,content:'<USER_REQUEST>\\n'+args.at(-1)+'\\n</USER_REQUEST>'});
if (!resumed) {
  row({type:'PLANNER_RESPONSE',source:'MODEL',step_index:2,model:args[1],content:'ready'});
} else {
  const now = new Date(), pad = n => String(n).padStart(2,'0');
  const stamp = pad(now.getMonth()+1)+pad(now.getDate())+' '+now.toTimeString().slice(0,8);
  fs.writeFileSync('evidence', JSON.stringify({log,mode:fs.statSync(log).mode&511}));
  fs.appendFileSync(log,'E'+stamp+'.101211    238 errorreport.go:271] agent executor error: generating and executing: transport error (ResourceExhausted, HTTP 429): Individual quota reached. Resets in 44m16s.: RESOURCE_EXHAUSTED (code 429): Individual quota reached. Sensitive. Resets in 44m16s.\\n');
}
`, { mode: 0o700 });
  usage(0);
  assert.equal((await run('agy')).reason, 'user_request_required');
  const denied = await run('agy', '--async', '--user-requested');
  assert.equal(denied.status, 'failed');
  assert.equal(denied.phase, 'preflight');
  assert.equal(denied.reason, 'quota_exhausted');
  assert.equal(denied.quota, 'gemini-5h');
  assert.equal(denied.resetAt, resetAt);
  assert.equal(tabs(), 0);
  const first = JSON.parse(await call(0, 'run', '--user-requested', '--kind', 'agy', '--task', 'first', '--model', 'claude-sonnet-5-5-low'));
  assert.equal(first.result, 'ready'); // other pool allowed
  rmSync(join(logDir, 'transcript_full.jsonl'));
  usage(0.002);
  const second = JSON.parse(await call(0, 'run', '--kind', 'agy', '--task', 'second', '--model', model));
  assert.equal(second.cleanup, 'closed');
  usage(0);
  const ask = () => call(1, 'ask', second.receipt, '--task', 'followup');
  assert.equal(JSON.parse(await ask()).phase, 'preflight');
  assert.equal(tabs(), 2);
  usage(0, new Date(0).toISOString());
  const runtime = JSON.parse(await ask());
  assert.equal(runtime.phase, 'turn');
  assert.equal(runtime.reason, 'quota_exhausted');
  assert.equal(runtime.cleanup, 'closed');
  assert.ok(Date.parse(runtime.resetAt) > Date.now());
  assert.equal(tabs(), 3);
  assert.doesNotMatch(JSON.stringify(runtime), /Sensitive/);
  const evidence = JSON.parse(readFileSync(join(cwd, 'evidence'), 'utf8'));
  assert.equal(evidence.mode, 0o600);
  assert.throws(() => readFileSync(evidence.log), { code: 'ENOENT' });
});

test('Codex breaker needs current ChatGPT ordinary denial, matching pool and no credits; timeout fails open', async t => {
  const { home, cwd, run } = await fixture(t);
  writeFileSync(join(home, 'codex'), `#!/usr/bin/env node
const fs = require('fs');
if (process.argv[2] !== 'app-server') process.exit(1);
const mode = fs.readFileSync('mode','utf8');
const limit = {limitId:'codex', primary:{ usedPercent:100,resetsAt:Math.ceil(Date.now()/1000)+300 },
  credits:{hasCredits:mode==='credits', unlimited:false}};
const replies = {
  initialize:{codexHome:process.env.HOME+'/.codex'},
  'config/read':{config:{model:'gpt',model_provider:mode==='custom'?'local':'openai'}},
  'account/read':{account:{type:mode==='api'?'apiKey':'chatgpt'}},
  'account/rateLimits/read':{ordinaryUsageAllowed:mode==='allowed',accountId:'private-account',
    rateLimits:limit, rateLimitsByLimitId:mode==='pools'?{codex:limit,other:{}}:{codex:limit}}
};
require('readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method}=JSON.parse(line);
  if (mode==='timeout') {
    // The wrapper dies but the process group (and its stdout pipe) lives on.
    const child = require('child_process').spawn('sleep',['20'],{stdio:['ignore','inherit','ignore']});
    fs.writeFileSync('descendant',String(child.pid));
    process.exit(0);
  }
  if (id) console.log(JSON.stringify({id,result:replies[method]}));
});
`, { mode: 0o700 });
  for (const mode of ['denied', 'credits', 'allowed', 'api', 'custom', 'pools', 'timeout']) {
    writeFileSync(join(cwd, 'mode'), mode);
    const result = await run('codex', '--user-requested');
    assert.doesNotMatch(JSON.stringify(result), /private-account/);
    if (mode === 'denied') {
      assert.equal(result.reason, 'quota_exhausted');
      assert.equal(result.phase, 'preflight');
      assert.ok(Date.parse(result.resetAt) > Date.now());
      assert.doesNotMatch(readFileSync(join(cwd, 'calls'), 'utf8'), /tab create/);
    } else assert.equal(result.reason, 'submission_unconfirmed', mode);
  }
  const pid = Number(readFileSync(join(cwd, 'descendant'), 'utf8'));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});
