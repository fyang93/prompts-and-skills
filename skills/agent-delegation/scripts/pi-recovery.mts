// Before submission, register the turn under the original parent. A detached
// finalizer replaces the pending pointer; store launch options, never the task or reply.
import { cancelTimeoutMs, digest, parentState } from './state.mts';
import { setTimeout as sleep } from 'node:timers/promises';
import { piReply } from './pi-reply.mts';
import { foregroundMs } from './policy.mts';
import { wakeSession, withdrawWake } from './wake.mts';

export type Target = { name: string; anchor: string; pane: string; model?: string };
export type Binding = { target: Target; receipt: string; path: string };
export type PiTab = {
  tab: string | number; id: string; socket: string; pid: number; pane: string; name: string;
  shell?: number; terminal?: string; unnamed?: boolean;
};
type Continuation = { options: string[]; model: string; thinking: string; stamp?: string };
export type Pointer = Binding & {
  pi: PiTab; ownerPid?: number; workspace?: string; wake?: boolean; cancelled?: boolean;
  resume?: Continuation; closedAt?: number; pendingChildren?: number;
  steers?: string[]; answerHash?: string; reason?: string; delivered?: boolean;
} & ({ cleanup: 'pending'; end?: number } | { cleanup: 'closed' | 'unconfirmed' | 'kept'; end: number });
let state: ReturnType<typeof parentState>;
let wake = false;
export const lifetime = 24 * 60 * 60 * 1000;

export function bindParent(session?: string, pane = process.env.HERDR_PANE_ID, parentIsPi = false, prune = true) {
  state = parentState(pane, session);
  if (prune) state.prune(Date.now() - lifetime);
  wake = !!wakeSession(process.env, parentIsPi);
}

function alive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { return process.kill(pid, 0); } catch { return false; }
}

export function remember(pointer: Pointer) {
  const key = digest(pointer.receipt);
  state.write(key, pointer);
  if (pointer.cancelled) state.archive(key);
  else if (pointer.cleanup === 'closed') archiveDelivered(key);
}

// Either side can be last. Check the other fact only after publishing our own.
export function archiveDelivered(key: string) {
  const saved = state.read(key);
  if (saved?.delivered && ((saved.cleanup === 'closed' && (saved.pi || saved.closedAt || saved.failure)) ||
    (!saved.pi && saved.cleanup === 'kept'))) state.archive(key);
}

function read(key: string, archived = false) {
  const data = state.read(key) ?? (archived && state.archived(key));
  if (!data) throw Error('receipt_unavailable');
  if (typeof data.receipt !== 'string' || digest(data.receipt) !== key ||
      (data.receipt.split('.')[1] === 'pi' && !data.pi)) throw Error('receipt_damaged');
  return data;
}

export function cancelled(saved: { receipt: string; target: { pane: string } }) {
  return { status: 'cancelled' as const, receipt: saved.receipt, pane: saved.target.pane, cleanup: 'closed' as const };
}

export function running(receipt: string, workspace: string | undefined) {
  const saved = read(digest(receipt));
  if (saved.cancelled) return saved;
  if (saved.cleanup !== 'pending' || saved.answerHash || saved.proof || saved.failure) throw Error('not_running');
  if (!saved.ownerPid || !alive(saved.ownerPid)) throw Error('owner_unavailable');
  if (!workspace || saved.workspace !== workspace) throw Error('wrong_parent');
  return saved;
}

// Only the detached owner can confirm cancellation: it serializes cleanup
// against normal completion. Never discard a racing answer or signal a PID.
export async function cancelReceipt(receipt: string, workspace: string | undefined, abortPi: (p: Pointer) => Promise<void>) {
  const key = digest(receipt);
  const saved = running(receipt, workspace);
  if (saved.cancelled) return cancelled(saved);
  if (saved.pi) await abortPi(saved);
  else if (!saved.accepted || saved.kind !== receipt.split('.')[1]) throw Error('not_running');
  const request = saved.pi ? undefined : state.requestCancel(key);
  const deadline = Date.now() + cancelTimeoutMs;
  try {
    for (;;) {
      // The owner can publish its terminal state immediately before exiting.
      const expired = Date.now() >= deadline || !alive(saved.ownerPid);
      const current = read(key);
      if (current.cancelled) {
        if (wake) withdrawWake(receipt);
        return cancelled(current);
      }
      if (current.answerHash || current.proof || current.failure) throw Error('not_running');
      const refusal = request?.refusal();
      if (refusal) throw Error(refusal);
      if (current.cleanup !== 'pending') throw Error(current.reason || current.error || 'cancel_unconfirmed');
      if (expired) throw Error('cancel_unconfirmed');
      await sleep(100);
    }
  } finally {
    request?.clear();
  }
}

// A host's background command may exit or lose its output. Only collect
// consumes the result; waiting is a read-only observation of the same receipt.
export async function observeReceipt(receipt: string, wait: boolean) {
  const key = digest(receipt);
  let stale = false;
  for (;;) {
    const saved = read(key);
    if (saved.cancelled) return cancelled(saved);
    if (saved.cleanup !== 'pending') return { status: 'ready', receipt };
    const pid = saved.ownerPid ?? saved.pi?.pid;
    const expired = saved.deadline && Date.now() > saved.deadline + 15000;
    const lost = pid ? !alive(pid) : !saved.deadline;
    if (lost || expired) {
      if (saved.answerHash || saved.proof || saved.failure) return { status: 'ready', receipt };
      // A worker can publish its final state and exit between read and kill(0).
      // Re-read before reporting failure; give live owners a tick after suspend.
      if (stale) throw Error('owner_unavailable');
      stale = true;
      if (lost || !wait) continue;
    } else stale = false;
    if (!wait) return { status: 'submitted', receipt, pane: saved.target.pane, wake: wake && !!saved.wake };
    await sleep(500);
  }
}

export function recovered(onDamaged: () => void, view?: { workspace: string; resources: Map<string, { terminal?: string; state: string }> }) {
  return state.receipts(!!view).flatMap(name => {
    try {
      const saved = read(name, !!view);
      const { target, receipt, cleanup, pi } = saved;
      const row = { receipt, pane: target.pane, recovered: cleanup !== 'pending' && !(pi && cleanup === 'kept') };
      if (!view) return [row];
      if (saved.workspace !== view.workspace || (cleanup === 'closed' && saved.delivered)) return [];
      const live = view.resources.get(target.pane);
      const terminal = pi?.terminal ?? target.terminal;
      const lost = cleanup === 'pending' && !alive(saved.ownerPid);
      const status = saved.failure ? 'failed' : saved.answerHash || saved.proof ? 'done' :
        cleanup === 'pending' && !lost ? 'running' : 'unconfirmed';
      const resource = !live ? 'gone' : terminal && live.terminal !== terminal ? 'changed' : live.state;
      return [{ ...row, kind: saved.kind ?? 'pi', status, cleanup, resource,
        ...saved.failure, reason: saved.failure?.reason ?? saved.reason ?? saved.error ?? (lost ? 'owner_unavailable' : undefined) }];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') onDamaged();
      return [];
    }
  });
}

export function pointer(receipt: string, resume = false): Pointer {
  const saved = read(digest(receipt), resume);
  if (resume && saved.cancelled) throw Error('not_resumable');
  if (resume && saved.cleanup === 'closed' && (!saved.closedAt || Date.now() - saved.closedAt >= lifetime))
    throw Error('receipt_expired');
  return saved;
}

export async function replay(receipt: string, direct = false) {
  const deadline = Date.now() + foregroundMs(wake);
  let saved = pointer(receipt);
  let proofSeenAt = 0;
  while (saved.cleanup === 'pending') {
    if (saved.answerHash && saved.end !== undefined) {
      proofSeenAt ||= Date.now();
      if ((saved.ownerPid && !alive(saved.ownerPid)) || Date.now() - proofSeenAt >= 15000) break;
    }
    if (!saved.answerHash && saved.ownerPid && !alive(saved.ownerPid)) {
      saved = pointer(receipt);
      if (saved.cleanup === 'pending' && !saved.answerHash) throw Error('owner_unavailable');
      break;
    }
    if (Date.now() >= deadline) {
      // An expired wait is not a failed turn while Pi is still running.
      if (!saved.pi || !alive(saved.pi.pid)) throw Error('timeout');
      return { status: 'submitted', pane: saved.target.pane, receipt, wake: wake && !!saved.wake, cleanup: 'pending' };
    }
    await sleep(100);
    saved = pointer(receipt);
  }
  if (saved.cancelled) return cancelled(saved);
  return verify(saved, direct);
}

export async function verify(saved: Pointer, direct = false) {
  const { receipt, end: expectedEnd, answerHash } = saved;
  const cleanup = saved.cleanup === 'closed' ? (direct ? 'closed' : 'recovered') : saved.cleanup;
  if (!answerHash || expectedEnd === undefined) {
    return { status: 'unconfirmed', reason: saved.cleanup === 'pending' ? 'pi_turn_unconfirmed' : (saved.reason ?? 'pi_turn_unconfirmed'), pane: saved.target.pane, receipt, cleanup };
  }
  const [, , anchor, , id] = receipt.split('.');
  const model = id ? Buffer.from(id, 'base64url').toString() : undefined;
  const result = await piReply(saved.path, anchor, async end => {
    if (end !== expectedEnd) throw Error('session_changed');
  }, model, false, saved.steers);
  if (digest(result) !== answerHash) throw Error('session_changed');
  if (cleanup === 'unconfirmed') return { status: 'unconfirmed', reason: 'close_unconfirmed',
    pane: saved.target.pane, receipt, cleanup, result };
  return { status: 'result_candidate', ...(saved.reason && { reason: saved.reason }),
    ...(saved.pendingChildren && { pendingChildren: saved.pendingChildren }), pane: saved.target.pane, receipt, cleanup, result };
}

export function forget(receipt: string) {
  try { state.remove(digest(receipt)); } catch { /* An undelivered pointer is safe to replay. */ }
  if (wake) withdrawWake(receipt);
}

// Pi and native receipts share the parent's store. Only acknowledge after stdout succeeds.
export function acknowledge(receipt: string, retain: boolean) {
  if (!retain) return forget(receipt);
  try {
    const key = digest(receipt);
    state.acknowledge(key);
    archiveDelivered(key);
  } catch { /* A concurrent collector may already have retired it. */ }
  if (wake) withdrawWake(receipt);
}
