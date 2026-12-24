// Before submission, register the turn under the original parent. A detached
// finalizer replaces the pending pointer; neither prompts nor answers are stored.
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
export type Pointer = Binding & { pi: PiTab } & ({ cleanup: 'pending'; end?: number; answerHash?: string; delivered?: boolean } |
  { cleanup: 'closed' | 'unconfirmed' | 'kept'; end: number; answerHash?: string; reason?: string; delivered?: boolean });
let state: ReturnType<typeof parentState>;
let wake = false;

export function bindParent(session?: string, pane = process.env.HERDR_PANE_ID, parentIsPi = false) {
  state = parentState(pane, session);
  wake = !!wakeSession(process.env, parentIsPi);
}

function alive(pid: number) {
  try { return process.kill(pid, 0); } catch { return false; }
}

export function remember(pointer: Pointer) {
  state.write(digest(pointer.receipt), pointer);
}

function read(key: string): Pointer {
  const data = state.read(key);
  if (!data || digest(data.receipt) !== key) throw Error('receipt_damaged');
  // Tern receipts from before the two Pi delivery paths were unified.
  if (!data.pi && data.tern) data.pi = { ...data.tern, pane: data.target.pane, name: data.target.name };
  return data;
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

export function pointer(receipt: string) {
  return read(digest(receipt));
}

export async function replay(receipt: string, direct = false) {
  const deadline = Date.now() + foregroundMs(wake);
  let saved = read(digest(receipt));
  let proofSeenAt = 0;
  while (saved.cleanup === 'pending') {
    if (saved.answerHash && saved.end !== undefined) {
      proofSeenAt ||= Date.now();
      if (Date.now() - proofSeenAt >= 15000) break;
    }
    if (Date.now() >= deadline) {
      // An expired wait is not a failed turn while Pi is still running.
      if (!saved.pi || !alive(saved.pi.pid)) throw Error('timeout');
      return { status: 'submitted', pane: saved.target.pane, receipt, wake, cleanup: 'pending' };
    }
    await sleep(100);
    saved = read(digest(receipt));
  }
  const { end: expectedEnd, answerHash } = saved;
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
  return { status: 'result_candidate', ...(saved.reason && { reason: saved.reason }), pane: saved.target.pane, receipt, cleanup, result };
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
    const saved = state.read(key);
    if (saved?.receipt === receipt && !saved.delivered) state.write(key, { ...saved, delivered: true });
  } catch { /* A concurrent collector may already have retired it. */ }
  if (wake) withdrawWake(receipt);
}
