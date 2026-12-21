// The detached owner survives the submitter. Only Herdr starts the actual
// interactive agent. Terminal text is never evidence of a reply or a session.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { digest, parentState } from './state.mts';
import { authorize, nativeTargets, nativeSeconds, type Grant, type RequestPane } from './config.mts';
import { agy, bounded, claude, codex, opencode, requireData } from './transcripts.mts';

const exec = promisify(execFile);
const safeFailures = new Set(['agent_blocked', 'agent_not_ready', 'native_timeout', 'session_changed',
  'authorization_changed', 'native_session_required', 'timeout', 'agent_prompt_stalled', 'claude_auth_failed', 'claude_rate_limited']);
type Job = { kind: string; title?: string; task: string; model?: string; grant?: Grant; keep?: boolean };
type Source = { session: string; path?: string };
type Proof = Source & { answerHash: string };
type Pointer = {
  receipt: string; kind: string; model?: string; task: { hash: string; length: number };
  target: { pane: string }; deadline: number; cleanup: 'pending' | 'closed' | 'kept' | 'unconfirmed';
  proof?: Proof; error?: string;
};
type Dispatch = { job: Job; receipt: string; parentSession?: string };
type Tab = { pane: string; tab: string; shell: number };
type Herdr = <T = unknown>(...args: string[]) => Promise<T>;
type Agent = RequestPane & { name: string; agent: string; agent_status: string; cwd: string; interactive_ready: boolean };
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
  const binding = agent.agent_session;
  if (binding && binding.agent !== kind) throw Error('session_changed');
  const id = binding?.kind === 'id' ? binding.value : undefined;
  const path = binding?.kind === 'path' ? binding.value : undefined;
  if (kind === 'claude') {
    const root = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
    const file = join(root, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'), assigned + '.jsonl');
    if ((path && path !== file) || (id && id !== assigned)) throw Error('session_changed');
    return { session: assigned, path: file };
  }
  if (kind === 'agy') {
    const session = id ?? path?.match(/\/brain\/([\da-f-]+)\//i)?.[1];
    if (binding?.source !== 'herdr:antigravity_cli' || !session || !uuid.test(session)) throw Error('native_session_required');
    const brain = realpathSync(join(homedir(), '.gemini/antigravity-cli/brain'));
    const file = join(brain, session, '.system_generated/logs/transcript_full.jsonl');
    return { session, path: file };
  }
  if (kind === 'codex') {
    const session = id ?? path?.match(/([\da-f-]{36})\.jsonl$/i)?.[1];
    if (binding?.source !== 'herdr:codex' || !session || !uuid.test(session)) throw Error('native_session_required');
    return { session, path: path ?? rollout(session, start) };
  }
  if (kind !== 'opencode' || binding?.source !== 'herdr:opencode' || !id || !/^ses_[\w-]+$/.test(id)) throw Error('native_session_required');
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

async function confirmGrant(job: Job, herdr: Herdr) {
  const parent = job.grant && (await herdr<{ pane: RequestPane }>('pane', 'get', job.grant.pane)).pane;
  try {
    const { model, grant } = authorize(job.kind, job.model, parent, !job.grant?.origin);
    requireData(model === job.model && grant?.pane === job.grant?.pane && grant?.turn === job.grant?.turn);
  } catch { throw Error('authorization_changed'); }
}

// Pin the actual foreground TUI and never close a replacement process or session.
function owner(herdr: Herdr, { pane, tab, shell }: Tab, name: string, kind: string) {
  let pid: number | undefined, session: string | undefined;
  return async (cleanup = false) => {
    const { pane: current } = await herdr<{ pane: { tab_id: string; cwd: string; agent?: string } }>('pane', 'get', pane);
    const { process_info: info } = await herdr<{ process_info: Info }>('pane', 'process-info', '--pane', pane);
    if (current.tab_id !== tab || current.cwd !== process.cwd() || shell <= 0 || info.shell_pid !== shell) throw Error('session_changed');
    // A crashed TUI may already have returned to the original shell.
    if (cleanup && !current.agent && info.foreground_process_group_id === shell) return;
    const { agent } = await herdr<{ agent: Agent }>('agent', 'get', pane);
    if (agent.pane_id !== pane || agent.name !== name || agent.agent !== kind || agent.cwd !== process.cwd() ||
        !info.foreground_processes.some(p => p.name === kind) ||
        (pid && pid !== info.foreground_process_group_id) ||
        (session && agent.agent_session?.value !== session)) throw Error('session_changed');
    pid = info.foreground_process_group_id;
    session ??= agent.agent_session?.value;
    return agent;
  };
}

export async function supervise(parentSession: string | undefined,
  open: (title: string) => Promise<Tab>, herdr: Herdr) {
  let raw = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) raw += chunk;
  const request: Dispatch = JSON.parse(raw);
  const { job, receipt } = request;
  const { kind, model, task } = job;
  requireData(parentSession === request.parentSession && nativeTargets.has(kind) &&
    (!job.grant || job.grant.pane === process.env.HERDR_PANE_ID) && receipt.startsWith('native.' + kind + '.'));
  const state = parentState(process.env.HERDR_PANE_ID, parentSession);
  const key = digest(receipt);
  requireData(!state.read(key));
  const start = Date.now(), deadline = start + nativeSeconds * 1000;
  const pointer: Pointer = { receipt, kind, model, deadline, cleanup: 'pending',
    target: { pane: '' }, task: { hash: digest(task), length: task.length } };
  state.write(key, pointer);
  const name = kind + '-task-' + key.slice(0, 8);
  const assigned = randomUUID();
  let verify: ReturnType<typeof owner> | undefined;
  let opening = false, accepted = false;
  try {
    await confirmGrant(job, herdr);
    opening = true;
    const tab = await open(job.title ?? kind + ' task ' + key.slice(0, 8));
    const { pane } = tab;
    pointer.target.pane = pane;
    verify = owner(herdr, tab, name, kind);
    await herdr('pane', 'report-metadata', pane, '--source', 'herdr-delegation',
      '--agent', kind, '--display-agent', kind);
    const flags = model ? ['--model', model] : [];
    if (kind === 'claude') flags.push('--session-id', assigned);
    if (kind === 'agy') flags.push('--no-server');
    if (kind === 'codex') flags.push('--no-daemon');
    await herdr('agent', 'start', name, '--kind', kind, '--pane', pane, ...(flags.length ? ['--', ...flags] : []));
    const ready = await verify();
    requireData(ready?.interactive_ready && ['idle', 'done'].includes(ready.agent_status));
    // Codex 0.178 fires SessionStart only on first input. Herdr also calls
    // the hook review dialog idle. Require a visible empty composer before
    // typing; only the later session hook and rollout can establish a result.
    if (kind === 'codex' && !ready.agent_session) {
      const screen = await herdr<string>('pane', 'read', pane, '--source', 'visible', '--format', 'text');
      if (!/^ *─{5,} *\r?\n *› [^\r\n]*\r?\n *─{5,} *$/m.test(screen)) throw Error('agent_not_ready');
    }
    await confirmGrant(job, herdr);
    const { agent } = await herdr<{ agent: Agent }>('agent', 'prompt', pane, task,
      '--wait', '--until', 'working', '--until', 'done', '--until', 'blocked', '--timeout', '10000');
    requireData(agent?.pane_id === pane && agent.name === name);
    if (agent.agent_status === 'blocked') throw Error('agent_blocked');
    accepted = true;
    state.write(key, pointer);
    let settled = 0, failures = 0;
    for (;;) {
      let current;
      try {
        current = await verify();
        failures = 0;
      } catch (error) {
        // Retry observation, never submission. A transient lookup failure
        // isn't evidence that an active turn failed.
        if (!(error instanceof Error && ['timeout', 'herdr_failed'].includes(error.message)) || ++failures > 3) throw error;
        await sleep(400);
        continue;
      }
      requireData(current);
      if (current.agent_status === 'blocked') throw Error('agent_blocked');
      // The synchronous wait budget is not a license to kill active work.
      if (Date.now() > pointer.deadline) {
        if (current.agent_status !== 'working' && !current.interactive_ready) throw Error('native_timeout');
        pointer.deadline = Date.now() + nativeSeconds * 1000;
        state.write(key, pointer);
      }
      if (current.interactive_ready && ['idle', 'done'].includes(current.agent_status)) {
        settled ||= Date.now();
        try {
          const ref = source(kind, current, assigned, start);
          const result = await readTurn(pointer, ref);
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
        let current = await verify(true);
        // The user may have typed into the same client during final flush.
        while (pointer.proof && !job.keep && current?.agent_status === 'working') {
          await sleep(400);
          current = await verify(true);
        }
        if (current && job.keep && accepted) pointer.cleanup = 'kept';
        else if (!current || !pointer.proof || ['idle', 'done'].includes(current.agent_status)) {
          await herdr('pane', 'close', pointer.target.pane);
          pointer.cleanup = 'closed';
        }
      } catch {
        const live = await herdr<{ panes: { pane_id: string }[] }>('pane', 'list').catch(() => undefined);
        if (live && !live.panes.some(p => p.pane_id === pointer.target.pane)) pointer.cleanup = 'closed';
      }
    }
    state.write(key, pointer);
  }
}

export async function nativeResult(receipt: string, parentSession?: string, submit?: Job, background = false) {
  const state = parentState(process.env.HERDR_PANE_ID, parentSession);
  const key = digest(receipt);
  let exited = false;
  if (submit) {
    const child = spawn(join(import.meta.dirname, 'herdr-delegate'), ['internal-native'], {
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
        if (saved.error || !saved.proof) return { ...common, status: 'unconfirmed' as const,
          reason: saved.error || 'native_turn_unconfirmed', cleanup: saved.cleanup };
        if (saved.cleanup === 'unconfirmed') return { ...common, status: 'unconfirmed' as const,
          reason: 'close_unconfirmed', cleanup: saved.cleanup, session: saved.proof.session,
          candidate: await readProof(saved, saved.proof) };
        return { ...common, status: 'result_candidate' as const, session: saved.proof.session,
          cleanup: saved.cleanup, result: await readProof(saved, saved.proof) };
      }
      if (exited || Date.now() > saved.deadline + 15000) throw Error('native_timeout');
      if (common.pane && Date.now() - start >= nativeSeconds * 1000) return { ...common, status: 'submitted' as const };
    }
    await sleep(100);
  }
}
