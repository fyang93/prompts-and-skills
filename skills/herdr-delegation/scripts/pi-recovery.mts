// Before submission, register the turn under the original parent. A detached
// finalizer replaces the pending pointer; neither prompts nor answers are stored.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { digest, parentState } from './state.mts';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { piReply } from './pi-reply.mts';

export type Target = { name: string; anchor: string; pane: string; model?: string };
export type Binding = { target: Target; receipt: string; path: string };
type Pointer = Binding & ({ cleanup: 'pending' } |
  { cleanup: 'closed' | 'unconfirmed'; end: number; answerHash?: string });
let state: ReturnType<typeof parentState>;

export function bindParent(session?: string) {
  state = parentState(process.env.HERDR_PANE_ID, session);
}

export function remember(pointer: Pointer) {
  state.write(digest(pointer.receipt), pointer);
}

function read(key: string): Pointer {
  const data = state.read(key);
  if (!data || digest(data.receipt) !== key) throw Error('receipt_damaged');
  return data;
}

export function recovered(onDamaged: () => void) {
  return state.receipts().flatMap(name => {
    try {
      const { target, receipt, cleanup } = read(name);
      return [{ receipt, pane: target.pane, recovered: cleanup !== 'pending' }];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') onDamaged();
      return [];
    }
  });
}

export function archivedPane(receipt: string) {
  return state.read(digest(receipt))?.target.pane;
}

export async function replay(receipt: string, direct = false) {
  const deadline = Date.now() + 120000;
  let saved = read(digest(receipt));
  while (saved.cleanup === 'pending') {
    if (Date.now() >= deadline) throw Error('timeout');
    await sleep(100);
    saved = read(digest(receipt));
  }
  const { end: expectedEnd, answerHash } = saved;
  const cleanup = saved.cleanup === 'closed' ? (direct ? 'closed' : 'recovered') : 'unconfirmed';
  if (!answerHash) return { status: 'unconfirmed', reason: 'pi_turn_unconfirmed', pane: saved.target.pane, receipt, cleanup };
  const [, , anchor, , id] = receipt.split('.');
  const model = id ? Buffer.from(id, 'base64url').toString() : undefined;
  const result = await piReply(saved.path, anchor, async end => {
    if (end !== expectedEnd) throw Error('session_changed');
  }, model);
  if (digest(result) !== answerHash) throw Error('session_changed');
  if (cleanup === 'unconfirmed') return { status: 'unconfirmed', reason: 'close_unconfirmed',
    pane: saved.target.pane, receipt, cleanup, result };
  return { status: 'result_candidate', pane: saved.target.pane, receipt, cleanup, result };
}

export function forget(receipt: string) {
  try { state.remove(digest(receipt)); } catch { /* An undelivered pointer is safe to replay. */ }
}

export type Startup = { pane: string; tab: string; name: string; shell: number; terminal?: string };

export async function observe(startup?: Startup) {
  const child = spawn(join(import.meta.dirname, 'herdr-delegate'), ['internal-watch'], {
    detached: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  child.stdin.on('error', () => {});
  await once(child, 'spawn');
  if (startup) child.stdin.write(JSON.stringify({ startup }) + '\n');
  return {
    async bind(binding: Binding, followUp: boolean) {
      child.stdin.write(JSON.stringify({ ...binding, followUp }) + '\n');
      const ready = await child.stdout[Symbol.asyncIterator]().next();
      if (ready.done || ready.value.toString().trim() !== 'ready') throw Error('observer_unavailable');
    },
    arm() { child.stdin.write('arm\n'); },
    finish(completed = false) {
      child.stdin.end(completed ? 'completed\n' : '');
      child.stdout.destroy();
      child.unref();
    },
  };
}
