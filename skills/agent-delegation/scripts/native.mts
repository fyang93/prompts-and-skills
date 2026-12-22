// The detached owner survives the submitter. Only Herdr starts the actual
// interactive agent. Terminal text is never evidence of a reply or a session.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { digest, parentState, sessionMarker } from './state.mts';
import { confirmGrant, nativeSeconds, type Dispatch as Delivery } from './config.mts';
import { herdr, openTab, watchFocus, type Pane } from './herdr.mts';
import { nativeTargets, sessionBinding, type RequestPane } from './parent.mts';
import { agy, bounded, claude, codex, opencode, requireData } from './transcripts.mts';

const exec = promisify(execFile);
const safeFailures = new Set(['user_active', 'focus_unavailable', 'agent_blocked', 'agent_not_ready', 'native_timeout', 'session_changed',
  'authorization_changed', 'authorization_spent', 'native_session_required', 'timeout', 'claude_auth_failed', 'claude_rate_limited']);
type Job = Delivery & { title?: string; keep?: boolean };
type Source = { session: string; path?: string };
type Proof = Source & { answerHash: string };
type Pointer = {
  receipt: string; kind: string; model?: string; task: { hash: string; length: number };
  target: { pane: string }; deadline: number; cleanup: 'pending' | 'closed' | 'kept' | 'unconfirmed';
  proof?: Proof; error?: string;
};
type Dispatch = { job: Job; receipt: string; parentSession?: string };
type Tab = Awaited<ReturnType<typeof openTab>>;
type Focus = Awaited<ReturnType<typeof watchFocus>>;
type Agent = RequestPane & { agent: string; agent_status: string; cwd: string };
type Info = { shell_pid: number; foreground_process_group_id: number; foreground_processes: { name: string; pid: number }[] };
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function rollout(id: string, start: number) {
  const root = process.env.CODEX_HOME || join(homedir(), '.codex');
  // Only inspect date directories for this invocation (including midnight/timezone boundaries).
  const dates = new Set<string>();
  for (const time of [start, Date.now()]) {
    const d = new Date(time);
    dates.add(d.toISOString().slice(0, 10));
    dates.add(new Date(time - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10));
  }
  const files = [...dates].flatMap(day => {
    const dir = join(root, 'sessions', ...day.split('-'));
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter(f => f.startsWith('rollout-') && f.endsWith('-' + id + '.jsonl')).map(f => join(dir, f));
  });
  requireData(files.length === 1);
  return files[0];
}


function source(kind: string, agent: Agent, assigned: string, start: number): Source {
  const binding = agent.agent_session && sessionBinding(agent);
  const { id, path } = binding ?? {};
  if (kind === 'claude') {
    const root = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
    const file = join(root, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'), assigned + '.jsonl');
    if ((path && path !== file) || (id && id !== assigned)) throw Error('session_changed');
    return { session: assigned, path: file };
  }
  if (!id) throw Error('native_session_required');
  if (kind === 'agy') {
    const session = id;
    const brain = realpathSync(join(homedir(), '.gemini/antigravity-cli/brain'));
    const file = join(brain, session, '.system_generated/logs/transcript_full.jsonl');
    return { session, path: file };
  }
  if (kind === 'codex') {
    return { session: id, path: path ?? rollout(id, start) };
  }
  requireData(kind === 'opencode');
  return { session: id };
}

async function readTurn({ kind, task, model }: Pointer, { session, path }: Source) {
  if (kind === 'opencode') {
    requireData(/^ses_[\w-]+$/.test(session));
    // export is read-only, not a prompt or a second agent.
    const { stdout } = await exec(kind, ['export', session, '--pure'], { timeout: 15000, maxBuffer: 8 * 1024 * 1024 });
    return opencode(stdout, session, task, model);
  }
  requireData(path && uuid.test(session));
  const raw = bounded(path);
  if (kind === 'agy') return agy(raw, task, model);
  if (kind === 'claude') return claude(raw, session, task);
  requireData(kind === 'codex');
  return codex(raw, session, task, model);
}

async function readProof(pointer: Pointer, proof: Proof) {
  const result = await readTurn(pointer, proof);
  requireData(digest(result) === proof.answerHash);
  return result;
}

// Herdr's agent.start rejects multiline arguments and can save the entire
// prompt in shell history. Only a random, single-use path enters the fresh
// shell. The interactive TUI receives literal argv, never paste + Enter.
async function launchNative(tab: Tab, focus: Focus, job: Job, assigned: string) {
  const { kind, model, task } = job;
  const args = model ? ['--model', model] : [];
  switch (kind) {
    case 'claude': args.push('--session-id', assigned, '--'); break;
    case 'codex': args.push('--no-daemon', '--'); break;
    case 'opencode': args.push('--prompt'); break;
    case 'agy': args.push('--no-server', '--prompt-interactive'); break;
    default: throw Error('interactive_adapter_required');
  }
  const dir = mkdtempSync('/tmp/hd-launch-');
  try {
    const command = [kind, ...args, task].map(arg => "'" + arg.replaceAll("'", "'\\''") + "'").join(' ');
    writeFileSync(dir + '/run', 'echo $$ > ' + dir + '/pid\nexec ' + command + '\n', { mode: 0o600 });
    await confirmGrant(job, herdr, true);
    focus.check(tab.pane);
    await herdr('pane', 'run', tab.pane, '/bin/sh ' + dir + '/run');
    for (let i = 0; i < 100; i++) {
      await sleep(50);
      if (existsSync(dir + '/pid')) {
        const pid = Number(readFileSync(dir + '/pid', 'utf8'));
        if (pid > 0) return pid;
      }
    }
    throw Error('agent_not_ready');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Pin the shell, then the exact process group started by the one-shot script.
function owner({ pane, tab, shell, terminal }: Tab, focus: Focus, kind: string) {
  let session: string | undefined;
  let visited = false;
  return async (pid?: number, cleanup = false) => {
    const { pane: current } = await herdr<{ pane: Pane & { cwd: string; agent?: string; focused?: boolean } }>('pane', 'get', pane);
    const { process_info: info } = await herdr<{ process_info: Info }>('pane', 'process-info', '--pane', pane);
    if (current.tab_id !== tab || !terminal || current.terminal_id !== terminal ||
        current.cwd !== process.cwd() || shell <= 0 || info.shell_pid !== shell) throw Error('session_changed');
    visited ||= current.focused !== false;
    if (!pid || cleanup) {
      focus.check(pane);
      if (visited) throw Error('user_active');
    }
    if (!current.agent && info.foreground_process_group_id === shell) {
      if (!pid || cleanup) return;
      throw Error('session_changed');
    }
    if (!pid || info.foreground_process_group_id !== pid) throw Error('session_changed');
    if (!current.agent && !cleanup) return;
    const { agent } = await herdr<{ agent: Agent }>('agent', 'get', pane);
    if (agent.pane_id !== pane || agent.agent !== kind || agent.cwd !== process.cwd() ||
        !info.foreground_processes.some(p => p.name === kind) ||
        (session && agent.agent_session?.value !== session)) throw Error('session_changed');
    session ??= agent.agent_session?.value;
    return agent;
  };
}

export async function supervise(parent: Pane) {
  const parentSession = parent.agent_session?.value;
  let raw = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) raw += chunk;
  const request: Dispatch = JSON.parse(raw);
  const { job, receipt } = request;
  const { kind, model, task } = job;
  requireData(parentSession === request.parentSession && nativeTargets.has(kind) &&
    job.grant?.pane === process.env.HERDR_PANE_ID && receipt.startsWith('native.' + kind + '.'));
  const state = parentState(process.env.HERDR_PANE_ID, parentSession);
  const key = digest(receipt);
  requireData(!state.read(key));
  // A TUI launched with an initial prompt may report unknown until the first
  // reply. Give it the normal startup window even with a short caller budget.
  const start = Date.now(), deadline = start + Math.max(30, nativeSeconds) * 1000;
  const pointer: Pointer = { receipt, kind, model, deadline, cleanup: 'pending',
    target: { pane: '' }, task: { hash: digest(task), length: task.length } };
  state.write(key, pointer);
  let focus: Focus | undefined, pid: number | undefined;
  const assigned = randomUUID();
  let verify: ReturnType<typeof owner> | undefined;
  let opening = false;
  try {
    await confirmGrant(job, herdr);
    focus = await watchFocus();
    opening = true;
    const tab = await openTab(parent, job.title ?? kind + ' task ' + key.slice(0, 8), focus);
    const { pane } = tab;
    pointer.target.pane = pane;
    verify = owner(tab, focus, kind);
    await herdr('pane', 'report-metadata', pane, '--source', 'herdr-delegation',
      '--agent', kind, '--display-agent', kind, '--token', 'hd_parent=' + job.grant.pane);
    await verify();
    pid = await launchNative(tab, focus, job, assigned);
    let accepted = false;
    let settled = 0, failures = 0;
    for (;;) {
      let current;
      try {
        current = await verify(pid);
        failures = 0;
      } catch (error) {
        // Retry observation, never submission. A transient lookup failure
        // isn't evidence that an active turn failed.
        if (!(error instanceof Error && ['timeout', 'herdr_failed'].includes(error.message)) || ++failures > 3) throw error;
        await sleep(400);
        continue;
      }
      if (!current) {
        if (accepted || Date.now() > start + 30000) throw Error('agent_not_ready');
        await sleep(100);
        continue;
      }
      if (!accepted) {
        if (current.agent_session) sessionMarker('delegated', sessionBinding(current).id).claim();
        accepted = true;
        state.write(key, pointer);
      }
      if (current.agent_status === 'blocked') throw Error('agent_blocked');
      // The synchronous wait budget is not a license to kill active work.
      if (Date.now() > pointer.deadline) {
        if (!current.agent_session && current.agent_status !== 'working') throw Error('native_timeout');
        pointer.deadline = Date.now() + nativeSeconds * 1000;
        state.write(key, pointer);
      }
      if (['idle', 'done'].includes(current.agent_status)) {
        settled ||= Date.now();
        try {
          const ref = source(kind, current, assigned, start);
          const result = await readTurn(pointer, ref);
          sessionMarker('delegated', ref.session).claim();
          pointer.proof = { ...ref, answerHash: digest(result) };
          break;
        } catch (error) {
          // Session hooks and final JSONL flushes can arrive after the UI becomes idle.
          if (Date.now() - settled > 5000) throw error;
        }
      } else {
        settled = 0;
      }
      await sleep(400);
    }
  } catch (error) {
    pointer.error = error instanceof Error && safeFailures.has(error.message) ? error.message : 'native_turn_unconfirmed';
  } finally {
    pointer.cleanup = opening ? 'unconfirmed' : 'closed';
    // Retry transient Herdr/exit races, rechecking ownership before every
    // attempt. An unrelated replacement must never be closed.
    for (const delay of [0, 200, 800, 2000]) {
      if (!verify || pointer.cleanup !== 'unconfirmed') break;
      if (delay) await sleep(delay);
      try {
        let current = await verify(pid, true);
        // The user may have typed into the same client during final flush.
        while (pointer.proof && !job.keep && current?.agent_status === 'working') {
          await sleep(400);
          current = await verify(pid, true);
        }
        if (current && job.keep && pid) pointer.cleanup = 'kept';
        else if (!current || !pointer.proof || ['idle', 'done'].includes(current.agent_status)) {
          focus!.check(pointer.target.pane);
          await herdr('pane', 'close', pointer.target.pane);
          pointer.cleanup = 'closed';
        }
      } catch (error) {
        if (error instanceof Error && ['user_active', 'focus_unavailable'].includes(error.message)) {
          pointer.cleanup = 'kept';
          pointer.error ??= error.message;
          break;
        }
        const live = await herdr<{ panes: { pane_id: string }[] }>('pane', 'list').catch(() => undefined);
        if (live && !live.panes.some(p => p.pane_id === pointer.target.pane)) pointer.cleanup = 'closed';
      }
    }
    focus?.stop();
    state.write(key, pointer);
  }
}

export async function nativeResult(receipt: string, parentSession?: string, submit?: Job, background = false) {
  const state = parentState(process.env.HERDR_PANE_ID, parentSession);
  const key = digest(receipt);
  let exited = false;
  if (submit) {
    const child = spawn(join(import.meta.dirname, 'delegate'), ['internal-native'], {
      detached: true, stdio: ['pipe', 'ignore', 'ignore'],
    });
    child.on('error', () => { exited = true; });
    child.on('exit', () => { exited = true; });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ job: submit, receipt, parentSession } satisfies Dispatch));
    child.unref();
  }
  const start = Date.now();
  for (;;) {
    const saved: Pointer | undefined = state.read(key);
    if (!saved) {
      if (!submit || exited || Date.now() > start + 10000) throw Error('native_receipt_unavailable');
    } else {
      requireData(saved.receipt === receipt && nativeTargets.has(saved.kind));
      const common = { receipt, pane: saved.target.pane, kind: saved.kind };
      if (background && common.pane && !saved.error) return { ...common, status: 'submitted' as const };
      if (saved.cleanup !== 'pending') {
        if (!saved.proof) return { ...common, status: 'unconfirmed' as const,
          reason: saved.error || 'native_turn_unconfirmed', cleanup: saved.cleanup };
        if (saved.cleanup === 'unconfirmed') return { ...common, status: 'unconfirmed' as const,
          reason: 'close_unconfirmed', cleanup: saved.cleanup, session: saved.proof.session,
          candidate: await readProof(saved, saved.proof) };
        return { ...common, status: 'result_candidate' as const, session: saved.proof.session,
          reason: saved.error, cleanup: saved.cleanup, result: await readProof(saved, saved.proof) };
      }
      if (exited || Date.now() > saved.deadline + 15000) throw Error('native_timeout');
      if (common.pane && Date.now() - start >= nativeSeconds * 1000) return { ...common, status: 'submitted' as const };
    }
    await sleep(100);
  }
}
