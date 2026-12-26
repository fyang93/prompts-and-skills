// The detached owner survives the submitter. Only Herdr starts the actual
// interactive agent. Terminal text is never evidence of a reply or a session.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { digest, guardSession, parentState, sessionMarker } from './state.mts';
import { confirmGrant, foregroundMs, type Dispatch as Delivery } from './policy.mts';
import { ensureIntegration, herdr, herdrWithTimeout, launchProcess, openTab, watchFocus, type Pane } from './herdr.mts';
import { nativeTargets, sessionBinding, type RequestPane } from './parent.mts';
import { archiveDelivered, cancelled, lifetime } from './pi-recovery.mts';
import { agy, bounded, claudeTurn, codex, opencode, requireData, turnSuffix, type Cursor } from './transcripts.mts';
import { wakeIfPending, wakeSession } from './wake.mts';
import { agyFailure, TurnFailure, type Failure } from './failures.mts';
import { preflight } from './preflight.mts';

const exec = promisify(execFile);
const safeFailures = new Set(['user_active', 'focus_unavailable', 'agent_blocked', 'agent_not_ready', 'native_timeout', 'session_changed',
  'authorization_changed', 'authorization_spent', 'native_session_required', 'timeout',
  'reply_unverified', 'still_active', 'background_pending', 'session_in_use', 'pane_busy', 'receipt_unavailable',
  'receipt_expired', 'reply_uncollected', 'not_resumable', 'model_changed', 'submission_unconfirmed']);
const fatalObserveErrors = new Set(['session_changed', 'model_changed', 'user_active']);
export const nativeTimings = {
  observeMs: 5_000,
  cleanupWaitMs: 10_000,
  proofWaitMs: 15_000,
  wakeDelayMs: 5_000,
  startupMs: 30_000,
  idleVerifyMs: 5_000,
  leaseMs: 60_000, // Owner heartbeat, not a work limit.
  stallMs: 30 * 60_000, // 3x Claude's 600s foreground Bash limit.
  backgroundPendingMs: 15 * 60_000, // Outlast Claude's default 600s background Bash limit.
  unacceptedMs: 300_000, // No session or transcript; shorter than the no-wake foreground wait.
};
type Job = Delivery & { title?: string; keep?: boolean; prior?: string };
type Source = { session: string; path?: string };
type Proof = Source & { answerHash: string; end?: number };
type Pointer = {
  receipt: string; kind: string; model?: string; task: { hash: string; length: number };
  target: { pane: string; terminal?: string }; deadline: number; cleanup: 'pending' | 'closed' | 'kept' | 'unconfirmed';
  workspace?: string; cancelled?: boolean;
  accepted?: boolean; ownerPid?: number; wake?: boolean; delivered?: boolean;
  proof?: Proof; failure?: Failure; error?: string;
  start?: Cursor; resume?: Cursor; closedAt?: number;
};
type Dispatch = { job: Job; receipt: string; parentSession?: string; wake?: string };
type Tab = Awaited<ReturnType<typeof openTab>>;
type Focus = Awaited<ReturnType<typeof watchFocus>>;
type Agent = RequestPane & { agent: string; agent_status: string; cwd: string };
type Info = { shell_pid: number; foreground_process_group_id: number; foreground_processes: { name: string; pid: number; argv?: string[] }[] };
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

function claudePath(session: string) {
  const root = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  return join(root, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'), session + '.jsonl');
}

function agySource(session: string) {
  const brain = realpathSync(join(homedir(), '.gemini/antigravity-cli/brain'));
  return { session, path: join(brain, session, '.system_generated/logs/transcript_full.jsonl') };
}

function source(kind: string, agent: Agent, assigned: string, start: number, resumed = false): Source {
  const binding = agent.agent_session && sessionBinding(agent);
  const { id, path } = binding ?? {};
  if (kind === 'claude') {
    const file = claudePath(assigned);
    if ((path && path !== file) || (id && id !== assigned)) throw Error('session_changed');
    return { session: assigned, path: file };
  }
  if (kind === 'agy' && resumed) {
    if (id && id !== assigned) throw Error('session_changed');
    return agySource(assigned);
  }
  if (!id) throw Error('native_session_required');
  if (kind === 'agy') return agySource(id);
  if (kind === 'codex') {
    return { session: id, path: path ?? rollout(id, start) };
  }
  requireData(kind === 'opencode');
  return { session: id };
}

type ReadOptions = {
  requireTurnDuration?: boolean; maxBytes?: number; refusal?: () => Failure | undefined; timeout?: number;
};

async function readTurn({ kind, task, model, start }: Pointer, { session, path }: Source,
  { requireTurnDuration, maxBytes, refusal, timeout = 15_000 }: ReadOptions = {}):
  Promise<{ text: string; end?: number; followUp?: boolean; cursor?: Cursor }> {
  if (kind === 'opencode') {
    requireData(/^ses_[\w-]+$/.test(session));
    // export is read-only, not a prompt or a second agent.
    const { stdout } = await exec(kind, ['export', session, '--pure'], { timeout, maxBuffer: 8 * 1024 * 1024 });
    return { text: opencode(stdout, session, task, model) };
  }
  requireData(path && uuid.test(session));
  const raw = bounded(path, 64 * 1024 * 1024, maxBytes);
  const end = Buffer.byteLength(raw, 'utf8');
  if (kind === 'agy' || kind === 'claude') {
    const suffix = start ? turnSuffix(raw, start) : raw;
    requireData(!start || typeof start.after === (kind === 'agy' ? 'number' : 'string'));
    const turn = kind === 'agy'
      ? agy(suffix, task, model, session, start?.after as number | undefined, refusal)
      : claudeTurn(suffix, session, task, { previous: start?.after as string | undefined, allowBackgroundPending: true });
    if ('backgroundPending' in turn) {
      if (turn.backgroundPending) throw Error('background_pending');
      if (requireTurnDuration) requireData(turn.hasTurnDuration);
    }
    if (start && turn.model !== start.model) throw Error('model_changed');
    const cursor = !turn.followUp && turn.after != null && turn.model
      ? { bytes: end, hash: digest(raw), after: turn.after, model: turn.model } : undefined;
    return { text: turn.text, followUp: turn.followUp, end, cursor };
  }
  requireData(kind === 'codex');
  return { text: codex(raw, session, task, model), end };
}

type Store = ReturnType<typeof parentState>;

// Both caller and detached supervisor resolve the old receipt independently.
// Only the supervisor may spend it, under the native session lock.
export function continuation(state: Store, receipt: string, kind: string) {
  if (kind !== 'claude' && kind !== 'agy') throw Error('not_resumable');
  const key = digest(receipt);
  const p: Pointer | undefined = state.read(key) ?? state.archived(key);
  if (!p || p.cleanup === 'kept' || p.receipt !== receipt || p.kind !== kind) throw Error('receipt_unavailable');
  if (!p.delivered) throw Error('reply_uncollected');
  if (p.cleanup !== 'closed' || !p.closedAt || p.error || !p.proof?.path || !p.resume ||
      !uuid.test(p.proof.session)) throw Error('not_resumable');
  if (Date.now() - p.closedAt >= lifetime) throw Error('receipt_expired');
  // Pin the observed model, even if the original run used a default or alias.
  const { session, path } = p.proof;
  if (path !== (kind === 'claude' ? claudePath(session) : agySource(session).path)) throw Error('session_changed');
  return { session, path, cursor: p.resume, model: p.resume.model };
}

async function checkIdle(kind: string, prior: ReturnType<typeof continuation>) {
  const { agents } = await herdrWithTimeout<{ agents: Agent[] }>(['agent', 'list'], 5000);
  for (const agent of agents) {
    if (agent.agent !== kind) continue;
    if (agent.agent_session) {
      if (sessionBinding(agent).id === prior.session) throw Error('session_in_use');
    } else {
      // Some versions of agy omit SessionStart on resume. Check explicit
      // native arguments too; an unbound --continue is ambiguous.
      const { process_info: info } = await herdrWithTimeout<{ process_info: Info }>(
        ['pane', 'process-info', '--pane', agent.pane_id], 5000);
      const args = info.foreground_processes.find(p => p.name === kind)?.argv;
      if (!args || args.some((s, i) => s === prior.session || s.endsWith('=' + prior.session) ||
          s === '--continue' || s === '-c' ||
          (['--resume', '-r', '--conversation'].includes(s) && !uuid.test(args[i + 1] ?? ''))))
        throw Error('session_in_use');
    }
  }
  // Reject edits, a new turn or a replaced transcript, not just changed length.
  try {
    const raw = bounded(prior.path);
    if (turnSuffix(raw, prior.cursor)) throw Error();
  } catch { throw Error('session_changed'); }
}

async function readProof(pointer: Pointer, proof: Proof) {
  const { text: result } = await readTurn(pointer, proof, { maxBytes: proof.end });
  requireData(digest(result) === proof.answerHash);
  return result;
}

function fileSize(path?: string) {
  if (!path) return -1;
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat?.isFile() ? stat.size : -1;
}

// Herdr's agent.start rejects multiline arguments and can save the entire
// prompt in shell history. Only a random, single-use path enters the fresh
// shell. The interactive TUI receives literal argv, never paste + Enter.
async function launchNative(tab: Tab, job: Job, assigned: string, log: string | undefined, beforeSend: () => Promise<void>) {
  const { kind, model, task } = job;
  const args = model ? ['--model', model] : [];
  switch (kind) {
    case 'claude': args.push('--dangerously-skip-permissions', job.prior ? '--resume' : '--session-id', assigned, '--'); break;
    case 'codex': args.push('--dangerously-bypass-approvals-and-sandbox', '--no-daemon', '--'); break;
    case 'opencode': args.push('--prompt'); break;
    case 'agy':
      args.push('--dangerously-skip-permissions', '--no-server', '--log-file', log!);
      if (job.prior) args.push('--conversation', assigned);
      args.push('--prompt-interactive');
      break;
    default: throw Error('interactive_adapter_required');
  }
  const policy = kind === 'claude' && !job.keep ? 'export CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1\n' : '';
  return launchProcess(tab.pane, [kind, ...args, task], beforeSend, policy);
}

// Pin the shell, then the exact process group started by the one-shot script.
function owner({ pane, tab, shell, terminal }: Tab, focus: Focus, kind: string, workspace?: string, resumeId?: string) {
  let session: string | undefined;
  return async (pid?: number, mode: 'observe' | 'cleanup' | 'cancel' = 'observe', timeoutMs?: number) => {
    const callHerdr = <T,>(...args: string[]) => herdrWithTimeout<T>(args, timeoutMs);
    const { pane: current } = await callHerdr<{ pane: Pane & { cwd: string; agent?: string; focused?: boolean } }>('pane', 'get', pane);
    const { process_info: info } = await callHerdr<{ process_info: Info }>('pane', 'process-info', '--pane', pane);
    if (current.tab_id !== tab || (workspace && current.workspace_id !== workspace) ||
        !terminal || current.terminal_id !== terminal ||
        current.cwd !== process.cwd() || shell <= 0 || info.shell_pid !== shell) throw Error('session_changed');
    // Before dispatch a visit may leave shell input. Once Claude or agy owns
    // the pane, its transcript distinguishes a submitted prompt from browsing.
    if (!pid || mode === 'cancel') {
      focus.check(pane);
      if (current.focused !== false) throw Error('user_active');
    }
    const cleanup = mode === 'cleanup';
    if (cleanup && current.focused && (!current.agent || (kind !== 'claude' && kind !== 'agy')))
      throw Error('user_active');
    // exec replaces the shell in place. Its PID alone is never proof of an empty tab.
    if (!pid && !current.agent && info.foreground_process_group_id === shell) return;
    if (!pid || info.foreground_process_group_id !== pid) throw Error('session_changed');
    if (!current.agent) {
      if (cleanup) throw Error('session_changed');
      return;
    }
    const { agent } = await callHerdr<{ agent: Agent }>('agent', 'get', pane);
    if (agent.pane_id !== pane || agent.agent !== kind || agent.cwd !== process.cwd() ||
        !info.foreground_processes.some(p => p.name === kind) ||
        (session && agent.agent_session?.value !== session)) throw Error('session_changed');
    if (resumeId) {
      if (agent.agent_session && sessionBinding(agent).id !== resumeId) throw Error('session_changed');
      if (!agent.agent_session && kind === 'agy') {
        const argv = info.foreground_processes.find(p => p.name === kind && p.pid === pid)?.argv;
        if (!argv || argv.at(-4) !== '--conversation' || argv.at(-3) !== resumeId ||
            argv.at(-2) !== '--prompt-interactive') throw Error('session_changed');
      }
    }
    session ??= agent.agent_session?.value;
    return agent;
  };
}

async function paneGone(pane: string, timeout: number) {
  const live = await herdrWithTimeout<{ panes: { pane_id: string }[] }>(['pane', 'list'], timeout).catch(() => undefined);
  return live?.panes && !live.panes.some(p => p.pane_id === pane);
}

// Lost close acknowledgement: retry only observation, never the close.
// Keep the observation budget inside the caller's cancellation window.
async function closeForCancel(pane: string) {
  try {
    await herdrWithTimeout(['pane', 'close', pane], nativeTimings.observeMs);
  } catch {
    const deadline = Date.now() + nativeTimings.observeMs;
    for (const delay of [0, 200, 800]) {
      if (delay) await sleep(delay);
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      if (await paneGone(pane, remaining)) return;
    }
    throw Error('cancel_unconfirmed');
  }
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
  // reply. Cover tab creation and startup here; acceptance switches to the lease.
  const start = Date.now(), deadline = start + nativeTimings.unacceptedMs;
  const activeWake = request.wake && wakeSession(process.env, parent.agent_session?.agent === 'pi') === request.wake
    ? request.wake : undefined;
  const pointer: Pointer = { receipt, kind, model, deadline, ownerPid: process.pid, cleanup: 'pending',
    workspace: parent.workspace_id, target: { pane: '' }, task: { hash: digest(task), length: task.length }, wake: !!activeWake };
  state.write(key, pointer);
  let focus: Focus | undefined, pid: number | undefined;
  let assigned: string = randomUUID();
  let release: Awaited<ReturnType<typeof guardSession>> | undefined;
  let verify: ReturnType<typeof owner> | undefined;
  const saveProof = (ref: Source, text: string, end?: number, error?: string) => {
    sessionMarker('delegated', ref.session).claim(job.grant.root);
    pointer.proof = { ...ref, answerHash: digest(text), end };
    if (error) pointer.error = error;
    state.write(key, pointer);
  };
  let opening = false;
  let logDir: string | undefined, log: string | undefined;
  let failedTurn: Source | undefined;
  const refusal = () => log ? agyFailure(bounded(log, 8 * 1024 * 1024), start) : undefined;
  try {
    await confirmGrant(job, herdr);
    let spend: (() => Promise<void>) | undefined;
    if (job.prior) {
      const old = job.prior;
      const prior = continuation(state, old, kind);
      release = await guardSession(prior.path);
      const check = async () => {
        const saved = continuation(state, old, kind);
        if (job.keep || saved.model !== model || saved.session !== prior.session || saved.path !== prior.path ||
            saved.cursor.hash !== prior.cursor.hash) throw Error('not_resumable');
        await checkIdle(kind, saved);
      };
      await check();
      assigned = prior.session;
      pointer.start = prior.cursor;
      spend = async () => {
        await check();
        await verify!();
        await confirmGrant(job, herdr, true);
        focus!.check(pointer.target.pane);
        // No retry past this point: even a failed pane.run may have delivered.
        state.remove(digest(old));
      };
    }
    // After authorization and resume checks, but before opening or spending.
    const denied = await preflight(kind, model);
    if (denied) {
      pointer.failure = denied;
      return;
    }
    if (kind === 'agy') {
      logDir = mkdtempSync('/tmp/hd-agy-');
      log = join(logDir, 'cli.log');
      writeFileSync(log, '', { mode: 0o600, flag: 'wx' });
    }
    focus = await watchFocus();
    opening = true;
    const tab = await openTab(parent, job.title ?? kind + ' task ' + key.slice(0, 8), focus);
    const { pane } = tab;
    pointer.target = { pane, terminal: tab.terminal };
    state.write(key, pointer);
    verify = owner(tab, focus, kind, parent.workspace_id, job.prior ? assigned : undefined);
    await herdr('pane', 'report-metadata', pane, '--source', 'agent-delegation',
      '--agent', kind, '--display-agent', kind, '--token', 'hd_parent=' + job.grant.pane);
    await ensureIntegration(kind);
    await verify();
    pid = await launchNative(tab, job, assigned, log, async () => {
      if (spend) await spend();
      else {
        await confirmGrant(job, herdr, true);
        focus!.check(pane);
      }
      // After write admission even an absent PID file may mean a live exec.
      // Never fall back to the pre-dispatch empty-shell rollback in that case.
      pid = tab.shell;
    });
    // Keep watching: without a draft API we can only cancel a native
    // pane that has never been visited since dispatch.
    const launchedAt = Date.now();
    let marked = false;
    let accepted = false;
    let settled = 0, failures = 0;
    let lastObserve = 0;
    let lastSize = -1;
    let lastGrowthAt = start;
    let pendingSince = 0, blockedSince = 0;
    for (;;) {
      let current;
      try {
        current = await verify(pid);
        failures = 0;
      } catch (error) {
        // Retry observation, never submission. A transient lookup failure
        // isn't evidence that an active turn failed.
        if (!(error instanceof Error && ['timeout', 'herdr_failed'].includes(error.message)) || ++failures > 3) throw error;
        await sleep(Math.min(400 * failures, 2000));
        continue;
      }
      if (!current) {
        if (accepted || Date.now() > launchedAt + nativeTimings.startupMs) throw Error('agent_not_ready');
        await sleep(100);
        continue;
      }
      // Herdr may bind the native session only after the first observation.
      if (!marked && current.agent_session) {
        sessionMarker('delegated', sessionBinding(current).id).claim(job.grant.root);
        marked = true;
      }
      if (!accepted) {
        accepted = true;
        pointer.accepted = true;
        pointer.deadline = Date.now() + nativeTimings.leaseMs;
        state.write(key, pointer);
      }
      const now = Date.now();
      let transcript = kind === 'claude' ? claudePath(assigned) : undefined;
      if (kind === 'agy' && (current.agent_session || job.prior)) {
        try { transcript = source(kind, current, assigned, start, !!job.prior).path; }
        catch { /* The first observation may precede creation of the brain directory. */ }
      }
      if (transcript) {
        const size = fileSize(transcript);
        if (size > lastSize) {
          lastSize = size;
          lastGrowthAt = now;
          // These are inactivity windows, not deadlines for all future work.
          // A background completion can be followed by a long, active turn.
          pendingSince = settled = 0;
        }
      }
      // Screen classification can briefly say "blocked" during a live turn.
      // Never answer a dialog; allow an established transcript to make progress.
      if (current.agent_status === 'blocked') blockedSince ||= now;
      else blockedSince = 0;
      const blocked = blockedSince > 0 && (lastSize <= 0 ||
        now - Math.max(blockedSince, lastGrowthAt) >= nativeTimings.startupMs);
      if (blocked && (kind !== 'agy' || lastSize <= 0)) throw Error('agent_blocked');
      // The synchronous wait budget is not a license to kill active work,
      // but stagnant working/unknown states must eventually converge.
      if (!current.agent_session && current.agent_status !== 'working' && lastSize < 0 &&
          now - start >= nativeTimings.unacceptedMs) throw Error('native_timeout');
      if ((kind === 'claude' || kind === 'agy') && ['unknown', 'working'].includes(current.agent_status) &&
          now - lastGrowthAt >= nativeTimings.stallMs) throw Error('native_timeout');
      // Renew at half-life so slow lookups or cleanup never look like a dead owner.
      if (pointer.deadline - now < nativeTimings.leaseMs / 2) {
        pointer.deadline = now + nativeTimings.leaseMs;
        state.write(key, pointer);
      }
      // Finish the slow Herdr ownership checks *before* the last transcript
      // read. A valid Claude turn wins even if Herdr still reports working.
      let cancelling = state.cancelRequests(key);
      if (cancelling) {
        try {
          const live = await verify(pid, 'cancel', nativeTimings.observeMs);
          if (!live) throw Error('session_changed');
          current = live;
        } catch (error) {
          const code = error instanceof Error ? error.message : '';
          cancelling.refuse(['user_active', 'focus_unavailable', 'session_changed'].includes(code)
            ? code : 'cancel_unconfirmed');
          cancelling = undefined;
        }
      }
      const idle = ['idle', 'done'].includes(current.agent_status);
      if (!idle) settled = 0;
      // Claude can prove completion even with stale Herdr status. Other
      // clients need an idle signal as well as a verified native answer.
      if (idle || blocked || (kind === 'claude' && (cancelling || now - lastObserve >= nativeTimings.observeMs))) {
        lastObserve = now;
        let ref: Source | undefined;
        try {
          ref = source(kind, current, assigned, start, !!job.prior);
          const turn = await readTurn(pointer, ref, { requireTurnDuration: !idle, refusal });
          if (blocked) throw Error('agent_blocked');
          saveProof(ref, turn.text, turn.end, turn.followUp ? 'user_active' : undefined);
          break;
        } catch (error) {
          if (ref && error instanceof TurnFailure) {
            failedTurn = ref;
            pointer.failure = error.failure;
            state.write(key, pointer);
            break;
          }
          if (blocked) throw Error('agent_blocked');
          if (error instanceof Error && fatalObserveErrors.has(error.message)) throw error;
          if (error instanceof Error && error.message === 'background_pending') {
            pendingSince ||= now;
            settled = 0;
          } else if (idle) {
            // Old bytes aren't evidence that the resumed client has started its turn.
            const starting = (kind === 'claude' || kind === 'agy') &&
              lastSize <= (pointer.start?.bytes ?? -1) && now - launchedAt <= nativeTimings.startupMs;
            if (!starting) settled ||= now;
            if (settled && now - settled > nativeTimings.idleVerifyMs) {
              if (kind === 'agy' && !current.agent_session && !job.prior) throw Error('native_session_required');
              throw Error('reply_unverified');
            }
          }
        }
      }
      // Do not reset this window on working/idle flicker, or turn an interim
      // answer into proof when the budget runs out. Leave a live client intact.
      if (pendingSince && now - pendingSince >= nativeTimings.backgroundPendingMs) throw Error('background_pending');
      if (cancelling && !idle && cancelling.active()) {
        try {
          focus.check(pane);
          await closeForCancel(pane);
          pointer.cancelled = true;
          break;
        } catch (error) {
          const code = error instanceof Error ? error.message : '';
          cancelling.refuse(['user_active', 'focus_unavailable'].includes(code) ? code : 'cancel_unconfirmed');
        }
      }
      await sleep(400);
    }
  } catch (error) {
    pointer.error = error instanceof Error && safeFailures.has(error.message) ? error.message : 'native_turn_unconfirmed';
  } finally {
    pointer.cleanup = opening && !pointer.cancelled ? 'unconfirmed' : 'closed';
    const cleanupDeadline = Date.now() + nativeTimings.cleanupWaitMs;
    const remaining = () => Math.max(0, cleanupDeadline - Date.now());
    // Retry transient Herdr/exit races, rechecking ownership before every
    // attempt. An unrelated or still-live unverified client must never be closed.
    for (const delay of [0, 200, 800, 2000]) {
      if (!verify || pointer.cleanup !== 'unconfirmed') break;
      const waitMs = Math.min(delay, remaining());
      if (waitMs > 0) await sleep(waitMs);
      if (remaining() === 0) {
        pointer.cleanup = pid ? 'kept' : 'unconfirmed';
        pointer.error ??= 'still_active';
        break;
      }
      try {
        let current = await verify(pid, 'cleanup', remaining());
        // A rejection is terminal only for its own turn. Unlike a successful
        // reply, preserve even an unsent draft after a visit to a failed tab.
        if (current && ((!pointer.proof && !failedTurn) || pointer.error === 'user_active' || job.keep)) {
          pointer.cleanup = 'kept';
          break;
        }
        // The user may have typed into the same client during final flush.
        while (current && ['working', 'unknown'].includes(current.agent_status)) {
          if (remaining() === 0) {
            pointer.cleanup = 'kept';
            pointer.error ??= 'still_active';
            break;
          }
          await sleep(Math.min(400, remaining()));
          current = await verify(pid, 'cleanup', remaining());
        }
        if (pointer.cleanup === 'kept') break;
        if (!current || ['idle', 'done'].includes(current.agent_status)) {
          if (current && failedTurn) {
            focus!.check(pointer.target.pane);
            const latest = await readTurn(pointer, failedTurn, { refusal, timeout: Math.max(1, remaining()) })
              .catch(error => error instanceof TurnFailure ? error.failure : undefined);
            if (!latest || !('reason' in latest) || latest.reason !== pointer.failure?.reason || remaining() <= 0) {
              pointer.cleanup = 'kept';
              pointer.error = 'reply_unverified';
              break;
            }
            // OpenCode export can take seconds. Re-check owner and focus.
            if (kind === 'opencode') {
              current = await verify(pid, 'cleanup', remaining());
              if (!current || !['idle', 'done'].includes(current.agent_status) || remaining() <= 0) throw Error('user_active');
            }
            focus!.check(pointer.target.pane);
          }
          // A new prompt or a resumed task during final flush is not ours to close.
          const proof = pointer.proof;
          if (current && proof && (kind === 'agy' || kind === 'claude') && fileSize(proof.path) !== proof.end) {
            const latest = await readTurn(pointer, proof);
            if (latest.followUp || digest(latest.text) !== proof.answerHash) throw Error('user_active');
          }
          await herdrWithTimeout(['pane', 'close', pointer.target.pane], remaining());
          pointer.cleanup = 'closed';
        } else {
          pointer.cleanup = 'kept';
          pointer.error ??= 'still_active';
        }
      } catch (error) {
        if (error instanceof Error && ['user_active', 'focus_unavailable'].includes(error.message)) {
          pointer.cleanup = 'kept';
          pointer.error ??= error.message;
          break;
        }
        if (remaining() > 0 && await paneGone(pointer.target.pane, remaining())) pointer.cleanup = 'closed';
      }
    }
    // Claude can flush its completion record during pane.close itself.
    // Only a verified final answer (not an intermediate one) beats cancellation.
    if (pointer.cancelled && kind === 'claude') {
      const ref = { session: assigned, path: claudePath(assigned) };
      const turn = await readTurn(pointer, ref, { requireTurnDuration: true }).catch(() => undefined);
      if (turn) {
        delete pointer.cancelled;
        saveProof(ref, turn.text, turn.end, turn.followUp ? 'user_active' : undefined);
      }
    }
    if (logDir) {
      try { rmSync(logDir, { recursive: true, force: true }); } catch { /* never lose the receipt */ }
    }
    await release?.();
    if (pointer.cleanup === 'closed' && pointer.proof && (kind === 'claude' || kind === 'agy')) {
      pointer.closedAt = Date.now();
      // Clients can append final metadata as the pane exits. Capture the
      // post-close boundary without changing the original delivery proof.
      if (!job.keep && !pointer.error) {
        try {
          const turn = await readTurn(pointer, pointer.proof);
          if (digest(turn.text) === pointer.proof.answerHash) pointer.resume = turn.cursor;
        } catch { /* A verified result is still collectible even if not resumable. */ }
      }
    }
    focus?.stop();
    state.write(key, pointer);
    if (pointer.cancelled) {
      state.archive(key);
      return;
    }
    if (pointer.closedAt || pointer.failure || pointer.cleanup === 'kept') archiveDelivered(key);
    if (activeWake) {
      await sleep(nativeTimings.wakeDelayMs);
      wakeIfPending(receipt, pointer.proof ? 'result' : pointer.failure ? 'failed' : 'unconfirmed', activeWake, () => state.read(key));
    }
  }
}

function announceReceipt(receipt: string, pane: string) {
  try {
    process.stderr.write(`receipt=${receipt} pane=${pane}\n`);
  } catch { /* Never fail delivery if stderr pipe is closed. */ }
}

export async function nativeResult(receipt: string, parentSession?: string, submit?: Job, background = false, parentIsPi = true) {
  const state = parentState(process.env.HERDR_PANE_ID, parentSession);
  const key = digest(receipt);
  const wake = wakeSession(process.env, parentIsPi);
  let exited = false;
  let announced = false;
  let proofSeenAt = 0;
  if (submit) {
    const child = spawn(join(import.meta.dirname, 'delegate'), ['internal-native'], {
      detached: true, stdio: ['pipe', 'ignore', 'ignore'],
    });
    child.on('error', () => { exited = true; });
    child.on('exit', () => { exited = true; });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ job: submit, receipt, parentSession, wake } satisfies Dispatch));
    child.unref();
  }
  const start = Date.now();
  for (;;) {
    const saved: Pointer | undefined = state.read(key);
    if (!saved) {
      if (!submit || exited || Date.now() > start + 10000) throw Error('native_receipt_unavailable');
    } else {
      requireData(saved.receipt === receipt && nativeTargets.has(saved.kind));
      if (saved.cancelled) return cancelled(saved);
      const common = { receipt, pane: saved.target.pane, kind: saved.kind };
      if (submit && common.pane && !announced) {
        announced = true;
        announceReceipt(receipt, common.pane);
      }
      if (submit && background && saved.accepted && !saved.error) {
        return { ...common, status: 'submitted' as const, wake: !!saved.wake };
      }
      if (saved.failure && (saved.cleanup !== 'pending' || exited || Date.now() > saved.deadline + 15000)) {
        return { ...common, status: 'failed' as const, ...saved.failure, cleanup: saved.cleanup,
          phase: common.pane ? 'turn' : 'preflight', cleanupReason: saved.error };
      }
      if (saved.cleanup !== 'pending') {
        if (!saved.proof) return { ...common, status: 'unconfirmed' as const,
          reason: saved.error || 'native_turn_unconfirmed', cleanup: saved.cleanup };
        if (saved.cleanup === 'unconfirmed') {
          const candidate = await readProof(saved, saved.proof);
          return { ...common, status: 'unconfirmed' as const,
            reason: 'close_unconfirmed', cleanup: saved.cleanup, session: saved.proof.session,
            candidate };
        }
        return { ...common, status: 'result_candidate' as const, session: saved.proof.session,
          reason: saved.error, cleanup: saved.cleanup, result: await readProof(saved, saved.proof) };
      }
      // A persisted proof must always be recoverable even after deadline/exit.
      if (saved.proof) {
        proofSeenAt ||= Date.now();
        if (background || exited || Date.now() - proofSeenAt >= nativeTimings.proofWaitMs) {
          const result = await readProof(saved, saved.proof);
          return { ...common, status: 'result_candidate' as const, session: saved.proof.session,
            reason: saved.error, cleanup: 'pending' as const, result };
        }
        await sleep(100);
        continue;
      }
      if (exited || Date.now() > saved.deadline + 15000) throw Error('native_timeout');
      if (saved.accepted && Date.now() - start >= foregroundMs(!!saved.wake && !!wake)) {
        return { ...common, status: 'submitted' as const, wake: !!saved.wake && !!wake };
      }
    }
    await sleep(100);
  }
}
