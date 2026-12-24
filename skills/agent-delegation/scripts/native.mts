// The detached owner survives the submitter. Only Herdr starts the actual
// interactive agent. Terminal text is never evidence of a reply or a session.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { digest, parentState, sessionMarker } from './state.mts';
import { confirmGrant, foregroundMs, type Dispatch as Delivery } from './config.mts';
import { ensureIntegration, herdr, herdrWithTimeout, openTab, watchFocus, type Pane } from './herdr.mts';
import { nativeTargets, sessionBinding, type RequestPane } from './parent.mts';
import { agy, bounded, claudeTurn, codex, opencode, requireData, type ClaudeTurnOptions } from './transcripts.mts';
import { publishWake, wakeSession } from './wake.mts';

const exec = promisify(execFile);
const safeFailures = new Set(['user_active', 'focus_unavailable', 'agent_blocked', 'agent_not_ready', 'native_timeout', 'session_changed',
  'authorization_changed', 'authorization_spent', 'native_session_required', 'timeout', 'claude_auth_failed', 'claude_rate_limited',
  'reply_unverified', 'still_active', 'background_pending']);
const fatalObserveErrors = new Set(['claude_auth_failed', 'claude_rate_limited', 'session_changed']);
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
type Job = Delivery & { title?: string; keep?: boolean };
type Source = { session: string; path?: string };
type Proof = Source & { answerHash: string; end?: number };
type Pointer = {
  receipt: string; kind: string; model?: string; task: { hash: string; length: number };
  target: { pane: string }; deadline: number; cleanup: 'pending' | 'closed' | 'kept' | 'unconfirmed';
  accepted?: boolean; wake?: boolean; delivered?: boolean;
  proof?: Proof; error?: string;
};
type Dispatch = { job: Job; receipt: string; parentSession?: string; wake?: string };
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

async function readTurn({ kind, task, model }: Pointer, { session, path }: Source, options?: ClaudeTurnOptions, maxBytes?: number) {
  if (kind === 'opencode') {
    requireData(/^ses_[\w-]+$/.test(session));
    // export is read-only, not a prompt or a second agent.
    const { stdout } = await exec(kind, ['export', session, '--pure'], { timeout: 15000, maxBuffer: 8 * 1024 * 1024 });
    return { text: opencode(stdout, session, task, model), end: undefined as number | undefined };
  }
  requireData(path && uuid.test(session));
  const raw = bounded(path, 64 * 1024 * 1024, maxBytes);
  const end = Buffer.byteLength(raw, 'utf8');
  if (kind === 'agy') return { text: agy(raw, task, model), end };
  if (kind === 'claude') return { text: claudeTurn(raw, session, task, options).text, end };
  requireData(kind === 'codex');
  return { text: codex(raw, session, task, model), end };
}

async function readProof(pointer: Pointer, proof: Proof) {
  const { text: result } = await readTurn(pointer, proof, { allowBackgroundPending: true }, proof.end);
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
async function launchNative(tab: Tab, focus: Focus, job: Job, assigned: string) {
  const { kind, model, task } = job;
  const args = model ? ['--model', model] : [];
  switch (kind) {
    case 'claude': args.push('--dangerously-skip-permissions', '--session-id', assigned, '--'); break;
    case 'codex': args.push('--dangerously-bypass-approvals-and-sandbox', '--no-daemon', '--'); break;
    case 'opencode': args.push('--prompt'); break;
    case 'agy': args.push('--dangerously-skip-permissions', '--no-server', '--prompt-interactive'); break;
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
function owner({ pane, tab, shell, terminal }: Tab, focus: Focus, kind: string, workspace?: string) {
  let session: string | undefined;
  let visited = false;
  return async (pid?: number, cleanup = false, timeoutMs?: number) => {
    const callHerdr = <T>(...args: string[]) => herdrWithTimeout<T>(args, timeoutMs);
    const { pane: current } = await callHerdr<{ pane: Pane & { cwd: string; agent?: string; focused?: boolean } }>('pane', 'get', pane);
    const { process_info: info } = await callHerdr<{ process_info: Info }>('pane', 'process-info', '--pane', pane);
    if (current.tab_id !== tab || (workspace && current.workspace_id !== workspace) ||
        !terminal || current.terminal_id !== terminal ||
        current.cwd !== process.cwd() || shell <= 0 || info.shell_pid !== shell) throw Error('session_changed');
    visited ||= current.focused !== false;
    if (!pid) {
      focus.check(pane);
      if (visited) throw Error('user_active');
    }
    if (!current.agent && info.foreground_process_group_id === shell) {
      if (!pid || cleanup) return;
      throw Error('session_changed');
    }
    if (!pid || info.foreground_process_group_id !== pid) throw Error('session_changed');
    if (!current.agent && !cleanup) return;
    const { agent } = await callHerdr<{ agent: Agent }>('agent', 'get', pane);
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
  // reply. Cover tab creation and startup here; acceptance switches to the lease.
  const start = Date.now(), deadline = start + nativeTimings.unacceptedMs;
  const activeWake = request.wake && wakeSession(process.env, parent.agent_session?.agent === 'pi') === request.wake
    ? request.wake : undefined;
  const pointer: Pointer = { receipt, kind, model, deadline, cleanup: 'pending',
    target: { pane: '' }, task: { hash: digest(task), length: task.length }, wake: !!activeWake };
  state.write(key, pointer);
  let focus: Focus | undefined, pid: number | undefined;
  const assigned = randomUUID();
  let verify: ReturnType<typeof owner> | undefined;
  const claudeTranscript = kind === 'claude'
    ? join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'), assigned + '.jsonl')
    : undefined;
  const saveProof = (ref: Source, text: string, end?: number, error?: string) => {
    sessionMarker('delegated', ref.session).claim();
    pointer.proof = { ...ref, answerHash: digest(text), end };
    if (error) pointer.error = error;
    state.write(key, pointer);
  };
  let opening = false;
  let keepOnBackground = false;
  try {
    await confirmGrant(job, herdr);
    focus = await watchFocus();
    opening = true;
    const tab = await openTab(parent, job.title ?? kind + ' task ' + key.slice(0, 8), focus);
    const { pane } = tab;
    pointer.target.pane = pane;
    state.write(key, pointer);
    verify = owner(tab, focus, kind, parent.workspace_id);
    await herdr('pane', 'report-metadata', pane, '--source', 'agent-delegation',
      '--agent', kind, '--display-agent', kind, '--token', 'hd_parent=' + job.grant.pane);
    await ensureIntegration(kind);
    await verify();
    pid = await launchNative(tab, focus, job, assigned);
    let accepted = false;
    let settled = 0, failures = 0;
    let lastObserve = 0;
    let lastSize = -1;
    let lastGrowthAt = start;
    let pendingSince = 0;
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
        if (accepted || Date.now() > start + nativeTimings.startupMs) throw Error('agent_not_ready');
        await sleep(100);
        continue;
      }
      if (!accepted) {
        if (current.agent_session) sessionMarker('delegated', sessionBinding(current).id).claim();
        accepted = true;
        pointer.accepted = true;
        pointer.deadline = Date.now() + nativeTimings.leaseMs;
        state.write(key, pointer);
      }
      if (current.agent_status === 'blocked') throw Error('agent_blocked');
      const now = Date.now();
      if (claudeTranscript) {
        const size = fileSize(claudeTranscript);
        if (size > lastSize) {
          lastSize = size;
          lastGrowthAt = now;
        }
      }
      // The synchronous wait budget is not a license to kill active work,
      // but stagnant working/unknown states must eventually converge.
      if (!current.agent_session && current.agent_status !== 'working' && lastSize < 0 &&
          now - start >= nativeTimings.unacceptedMs) throw Error('native_timeout');
      if (claudeTranscript && ['unknown', 'working'].includes(current.agent_status) &&
          now - lastGrowthAt >= nativeTimings.stallMs) throw Error('native_timeout');
      // Renew at half-life so slow lookups or cleanup never look like a dead owner.
      if (pointer.deadline - now < nativeTimings.leaseMs / 2) {
        pointer.deadline = now + nativeTimings.leaseMs;
        state.write(key, pointer);
      }
      if (['idle', 'done'].includes(current.agent_status)) {
        settled ||= now;
        try {
          const ref = source(kind, current, assigned, start);
          if (kind === 'claude') {
            const raw = bounded(ref.path!);
            const turn = claudeTurn(raw, ref.session, pointer.task, { allowBackgroundPending: true });
            if (turn.backgroundPending) {
              // Track background pending window independently from initial startup deadline.
              pendingSince ||= now;
              if (now - pendingSince < nativeTimings.backgroundPendingMs) {
                settled = 0;
                await sleep(400);
                continue;
              }
              keepOnBackground = true;
              saveProof(ref, turn.text, Buffer.byteLength(raw, 'utf8'), 'background_pending');
              break;
            }
            pendingSince = 0;
            saveProof(ref, turn.text, Buffer.byteLength(raw, 'utf8'));
          } else {
            const { text: result, end } = await readTurn(pointer, ref);
            saveProof(ref, result, end);
          }
          break;
        } catch (error) {
          const missingTranscript = kind === 'claude' && claudeTranscript && !existsSync(claudeTranscript);
          if (missingTranscript && now - start <= nativeTimings.startupMs) {
            settled = 0;
          } else if (now - settled > nativeTimings.idleVerifyMs) {
            if (!(error instanceof Error && safeFailures.has(error.message))) {
              throw Error('reply_unverified');
            }
            throw error;
          }
        }
      } else {
        settled = 0;
        pendingSince = 0;
        // Periodically verify Claude's transcript even if Herdr status is stuck
        // at working/unknown, requiring both end_turn and turn_duration.
        if (kind === 'claude' && now - lastObserve >= nativeTimings.observeMs) {
          lastObserve = now;
          try {
            const ref = source(kind, current, assigned, start);
            const { text: result, end } = await readTurn(pointer, ref, { requireTurnDuration: true });
            saveProof(ref, result, end);
            break;
          } catch (error) {
            if (error instanceof Error && fatalObserveErrors.has(error.message)) throw error;
          }
        }
      }
      await sleep(400);
    }
  } catch (error) {
    pointer.error = error instanceof Error && safeFailures.has(error.message) ? error.message : 'native_turn_unconfirmed';
  } finally {
    pointer.cleanup = opening ? 'unconfirmed' : 'closed';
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
        let current = await verify(pid, true, remaining());
        // Never close a live client without a verified proof.
        if (current && !pointer.proof) {
          pointer.cleanup = 'kept';
          break;
        }
        // The user may have typed into the same client during final flush.
        while (pointer.proof && !job.keep && !keepOnBackground && current && ['working', 'unknown'].includes(current.agent_status)) {
          if (remaining() === 0) {
            pointer.cleanup = 'kept';
            pointer.error ??= 'still_active';
            break;
          }
          await sleep(Math.min(400, remaining()));
          current = await verify(pid, true, remaining());
        }
        if (pointer.cleanup === 'kept') break;
        if (current && (job.keep || keepOnBackground) && pid) {
          pointer.cleanup = 'kept';
        } else if (!current || (pointer.proof && ['idle', 'done'].includes(current.agent_status))) {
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
        if (remaining() > 0) {
          const live = await herdrWithTimeout<{ panes: { pane_id: string }[] }>(['pane', 'list'], remaining()).catch(() => undefined);
          if (live && !live.panes.some(p => p.pane_id === pointer.target.pane)) pointer.cleanup = 'closed';
        }
      }
    }
    focus?.stop();
    const latestBeforeWrite: Pointer | undefined = state.read(key);
    if (latestBeforeWrite?.delivered) pointer.delivered = true;
    state.write(key, pointer);
    if (activeWake) {
      await sleep(nativeTimings.wakeDelayMs);
      const latest: Pointer | undefined = state.read(key);
      if (latest && !latest.delivered) {
        publishWake(receipt, pointer.proof ? 'result' : 'unconfirmed', activeWake);
      }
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
  const wake = submit ? wakeSession(process.env, parentIsPi) : undefined;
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
      const common = { receipt, pane: saved.target.pane, kind: saved.kind };
      if (submit && common.pane && !announced) {
        announced = true;
        announceReceipt(receipt, common.pane);
      }
      if (background && saved.accepted && !saved.error) {
        return { ...common, status: 'submitted' as const, wake: !!saved.wake };
      }
      if (saved.cleanup !== 'pending') {
        if (!saved.proof) return { ...common, status: 'unconfirmed' as const,
          reason: saved.error || 'native_turn_unconfirmed', cleanup: saved.cleanup };
        if (saved.cleanup === 'unconfirmed') {
          const candidate = await readProof(saved, saved.proof);
          const fresh: Pointer | undefined = state.read(key);
          if (fresh && !fresh.delivered) state.write(key, { ...fresh, delivered: true });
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
        if (exited || Date.now() - proofSeenAt >= nativeTimings.proofWaitMs) {
          const result = await readProof(saved, saved.proof);
          const fresh: Pointer | undefined = state.read(key);
          if (fresh && !fresh.delivered) state.write(key, { ...fresh, delivered: true });
          return { ...common, status: 'result_candidate' as const, session: saved.proof.session,
            reason: saved.error, cleanup: 'pending' as const, result };
        }
        await sleep(100);
        continue;
      }
      if (exited || Date.now() > saved.deadline + 15000) throw Error('native_timeout');
      if (saved.accepted && Date.now() - start >= foregroundMs(!!saved.wake)) {
        return { ...common, status: 'submitted' as const, wake: !!saved.wake };
      }
    }
    await sleep(100);
  }
}
