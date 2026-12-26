// Before submission, register the turn under the original parent. A detached
// finalizer replaces the pending pointer; store launch options, never the task or reply.
import { digest, parentState } from './state.mts';
import { setTimeout as sleep } from 'node:timers/promises';
import { piReply } from './pi-reply.mts';
import { foregroundMs } from './config.mts';
import { wakeSession, withdrawWake } from './wake.mts';

export type Target = { name: string; anchor: string; pane: string; model?: string };
export type Binding = { target: Target; receipt: string; path: string };
export type PiTab = {
  tab: string | number; id: string; socket: string; pid: number; pane: string; name: string;
  shell?: number; terminal?: string;
};
type Continuation = { options: string[]; model: string; thinking: string; stamp?: string };
export type Pointer = Binding & {
  pi: PiTab; ownerPid?: number; wake?: boolean; resume?: Continuation; closedAt?: number; pendingChildren?: number;
  answerHash?: string; reason?: string; delivered?: boolean;
} & ({ cleanup: 'pending'; end?: number } | { cleanup: 'closed' | 'unconfirmed' | 'kept'; end: number });
let state: ReturnType<typeof parentState>;
let wake = false;
export const lifetime = 24 * 60 * 60 * 1000;

export function bindParent(session?: string, pane = process.env.HERDR_PANE_ID, parentIsPi = false) {
  state = parentState(pane, session);
  state.prune(Date.now() - lifetime);
  wake = !!wakeSession(process.env, parentIsPi);
}

function alive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { return process.kill(pid, 0); } catch { return false; }
}

export function remember(pointer: Pointer) {
  const key = digest(pointer.receipt);
  state.write(key, pointer);
  if (pointer.cleanup === 'closed') archiveDelivered(key);
}

// Either side can be last. Check the other fact only after publishing our own.
export function archiveDelivered(key: string) {
  const saved = state.read(key);
  if (saved?.cleanup === 'closed' && saved.delivered && (saved.pi || saved.closedAt)) state.archive(key);
}

function read(key: string, archived = false): Pointer {
  const data = state.read(key) ?? (archived && state.archived(key));
  if (archived && !data) throw Error('receipt_unavailable');
  if (!data || digest(data.receipt) !== key) throw Error('receipt_damaged');
  // Tern receipts from before the two Pi delivery paths were unified.
  if (!data.pi && data.tern) data.pi = { ...data.tern, pane: data.target.pane, name: data.target.name };
  return data;
}

// A host's background command may exit or lose its output. Only collect
// consumes the result; waiting is a read-only observation of the same receipt.
export async function observeReceipt(receipt: string, wait: boolean) {
  const key = digest(receipt);
  let stale = false;
  for (;;) {
    const saved = state.read(key);
    if (!saved || saved.receipt !== receipt) throw Error('receipt_unavailable');
    if (saved.cleanup !== 'pending') return { status: 'ready', receipt };
    const pid = saved.ownerPid ?? saved.pi?.pid;
    const expired = saved.deadline && Date.now() > saved.deadline + 15000;
    const lost = pid ? !alive(pid) : !saved.deadline;
    if (lost || expired) {
      if (saved.answerHash || saved.proof) return { status: 'ready', receipt };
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

export function recovered(onDamaged: () => void) {
  return state.receipts().flatMap(name => {
    try {
      const { target, receipt, cleanup, pi } = read(name);
      return [{ receipt, pane: target.pane, recovered: cleanup !== 'pending' && !(pi && cleanup === 'kept') }];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') onDamaged();
      return [];
    }
  });
}

export function pointer(receipt: string, resume = false) {
  const saved = read(digest(receipt), resume);
  if (resume && saved.cleanup === 'closed' && (!saved.closedAt || Date.now() - saved.closedAt >= lifetime))
    throw Error('receipt_expired');
  return saved;
}

export async function replay(receipt: string, direct = false) {
  const deadline = Date.now() + foregroundMs(wake);
  let saved = read(digest(receipt));
  let proofSeenAt = 0;
  while (saved.cleanup === 'pending') {
    if (saved.answerHash && saved.end !== undefined) {
      proofSeenAt ||= Date.now();
      if ((saved.ownerPid && !alive(saved.ownerPid)) || Date.now() - proofSeenAt >= 15000) break;
    }
    if (!saved.answerHash && saved.ownerPid && !alive(saved.ownerPid)) {
      saved = read(digest(receipt));
      if (saved.cleanup === 'pending' && !saved.answerHash) throw Error('owner_unavailable');
      break;
    }
    if (Date.now() >= deadline) {
      // An expired wait is not a failed turn while Pi is still running.
      if (!saved.pi || !alive(saved.pi.pid)) throw Error('timeout');
      return { status: 'submitted', pane: saved.target.pane, receipt, wake: wake && !!saved.wake, cleanup: 'pending' };
    }
    await sleep(100);
    saved = read(digest(receipt));
  }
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
  }, model);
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
