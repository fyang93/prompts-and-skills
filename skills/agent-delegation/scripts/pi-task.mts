import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmdirSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Grant } from './config.mts';
import { digest, guardPane, sessionMarker } from './state.mts';
import { forget, pointer, remember, replay, type Pointer, type PiTab } from './pi-recovery.mts';
import { failedTurnEnd, piAnchor, piReply, PiReplyError, piSize } from './pi-reply.mts';
import { wakeIfPending, wakeSession } from './wake.mts';

export type PiTerminal = {
  open(session: string, title: string, name: string, id: string, socket: string, args: string[]): Promise<PiTab>;
  start?(target: PiTab, args: string[]): Promise<void>;
  label?(target: PiTab, title: string): Promise<void>;
  inspect(target: PiTab, path?: string): Promise<number | 'exited' | 'gone'>;
  close(pane: string): Promise<void>;
};
type Submission = { name: string; title?: string; model?: string; task: string; native: string[]; keep?: boolean; receipt?: string };
const scope = process.env.HERDR_SOCKET_PATH || process.env.TERN_PANE_SOCKET;

function check(value: unknown, code: string): asserts value {
  if (!value) throw Error(code);
}

// Detach before creating any tabs. Even a killed launcher leaves the worker
// responsible for settlement, cleanup and the original parent's receipt.
export async function dispatch(argv: string[], grant: Grant) {
  const child = spawn(join(import.meta.dirname, 'delegate'), ['internal-pi'], {
    detached: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  child.stdin.on('error', () => {});
  await once(child, 'spawn');
  child.stdin.end(JSON.stringify({ argv, grant }));
  const lines = createInterface({ input: child.stdout });
  try {
    const { value } = await lines[Symbol.asyncIterator]().next();
    // Read only the launch acknowledgement; completion is in the receipt.
    check(value, 'pi_worker_unavailable');
    return JSON.parse(value);
  } finally {
    lines.close();
    child.stdout.destroy();
    child.unref();
  }
}

async function channel(host: PiTerminal, target: PiTab, startup = false) {
  const deadline = Date.now() + 20000;
  for (;;) {
    const client = createConnection(target.socket);
    client.on('error', () => client.destroy());
    try {
      await once(client, 'connect');
    } catch {
      if (!startup || Date.now() >= deadline) throw Error('pi_bridge_unavailable');
      await sleep(100);
      continue;
    }
    client.setTimeout(10000, () => client.destroy());
    const lines = createInterface({ input: client })[Symbol.asyncIterator]();
    const next = async () => (await lines.next()).value;
    try {
      const line = await next();
      check(line, 'pi_bridge_unavailable');
      const hello = JSON.parse(line);
      check(hello.id === target.id && hello.pane === target.pane && hello.pid > 0 &&
        (!target.pid || hello.pid === target.pid) && isAbsolute(hello.path) && hello.path.endsWith('.jsonl') &&
        hello.pid === await host.inspect(target, hello.path), 'identity_changed');
      target.pid = hello.pid;
      return { path: hello.path as string, client, next };
    } catch (error) {
      client.destroy();
      throw error;
    }
  }
}

function removeSocket(socket: string) {
  check(/^\/tmp\/pi-delegate-[\w-]+\/channel$/.test(socket), 'invalid_channel');
  rmSync(socket, { force: true });
  try { rmdirSync(dirname(socket)); } catch { /* The child may already have removed it. */ }
}

async function close(host: PiTerminal, target: PiTab, size?: number) {
  let status = await host.inspect(target);
  // A kept Pi may have exited long ago. Its former shell can now belong
  // to the user. Only reclaim shells during launch rollback or a live exit.
  if (status === 'exited' && target.shell && target.pid && size !== undefined) throw Error('session_changed');
  if (typeof status === 'number') {
    check(size !== undefined, 'close_unconfirmed');
    const { client, next } = await channel(host, target);
    try {
      client.write(JSON.stringify({ size, close: target.shell ? 'check' : 'exit' }) + '\n');
      const result = await next();
      check(result === 'closing', result === 'draft_present' ? result : 'close_unconfirmed');
    } finally { client.destroy(); }
    // Tern can keep an exited block. Herdr closes the dedicated shell and Pi together.
    if (!target.shell) {
      for (let i = 0; i < 40 && typeof status === 'number'; i++) {
        await sleep(100);
        try { status = await host.inspect(target); }
        catch (error) {
          // Tern can lose the foreground PID before it reports the block exited.
          // Retry only the observation; this is not permission to close.
          if (!(error instanceof Error && error.message === 'foreground_unconfirmed')) throw error;
        }
      }
      check(typeof status !== 'number', 'close_unconfirmed');
    }
  }
  if (status !== 'gone') await host.close(target.pane);
  removeSocket(target.socket);
}

async function launch(host: PiTerminal, job: Submission, session: string) {
  const id = randomUUID();
  const socket = join(mkdtempSync('/tmp/pi-delegate-'), 'channel');
  const title = job.title ?? 'Pi task ' + job.name.slice(-8);
  const args = ['--session-id', id, '-e', join(import.meta.dirname, 'pi-bridge.ts'),
    '--delegation-socket', socket, ...job.native];
  let target: PiTab | undefined;
  try {
    target = await host.open(session, title, job.name, id, socket, args);
    await host.start?.(target, args);
    await host.label?.(target, title);
    return target;
  } catch (error) {
    if (target) {
      await close(host, target, 0);
      if (error instanceof Error) Object.assign(error, { pane: target.pane });
    } else removeSocket(socket);
    throw error;
  }
}

export async function collect(host: PiTerminal, receipt: string, keep = false, closing = false, direct = false) {
  const answer = await replay(receipt, direct);
  if (!closing && (answer.status === 'unconfirmed' || answer.reason === 'draft_present')) return answer;
  if (answer.cleanup !== 'kept') {
    check(!closing, 'not_kept');
    return answer;
  }
  const saved = pointer(receipt);
  check(saved.pi && saved.cleanup === 'kept', 'not_kept');
  if (!keep) {
    const release = await guardPane(saved.target.pane, scope);
    try {
      check(pointer(receipt).cleanup === 'kept', 'not_kept');
      await close(host, saved.pi, saved.end);
    } catch (error) {
      if (!closing && error instanceof Error && error.message === 'draft_present') {
        return { ...answer, reason: 'draft_present' };
      }
      throw error;
    } finally { await release(); }
    if (closing) return { status: 'closed', pane: saved.target.pane, receipt };
    answer.cleanup = 'closed';
  }
  return answer;
}

export async function submit(host: PiTerminal, job: Submission, session: string, grant: Grant, confirm: () => Promise<void>) {
  const { name, model, task } = job;
  const previous = job.receipt ? pointer(job.receipt) : undefined;
  if (previous) check(previous.cleanup === 'kept' && previous.pi && previous.answerHash, 'not_kept');
  const target = previous ? previous.pi : await launch(host, job, session);
  const release = previous ? await guardPane(target.pane, scope) : undefined;
  const { pane } = target;
  let connection: Awaited<ReturnType<typeof channel>> | undefined;
  let pending: Pointer | undefined;
  let attempted = false;
  let submitted = false;
  try {
    if (previous) await replay(previous.receipt);
    connection = await channel(host, target, !previous);
    const { client, next, path } = connection;
    check(!previous || previous.path === path, 'session_changed');
    const size = previous?.cleanup === 'kept' ? previous.end : 0;
    const anchor = piAnchor(path, task, size);
    const hash = digest(JSON.stringify([grant, target, path, anchor, model])).slice(0, 24);
    const receipt = [name, 'pi', anchor, hash, model && Buffer.from(model).toString('base64url')].filter(Boolean).join('.');
    pending = { receipt, path, target: { pane, name, anchor, model }, pi: target, cleanup: 'pending' };
    sessionMarker('delegated', path).claim();
    remember(pending);
    await confirm();
    check(piSize(path) === size, 'session_changed');
    attempted = true;
    client.write(JSON.stringify({ task, model, size }) + '\n');
    const ack = await next();
    if (ack === 'not_ready') attempted = false;
    check(ack === 'started', 'submission_unconfirmed');
    submitted = true;
    if (previous) forget(previous.receipt);
    client.setTimeout(0);
    const wake = wakeSession(process.env, grant.cross !== true);
    void finish(host, pending, connection, !!job.keep, wake);
    return { status: 'submitted', receipt, pane, wake: !!wake };
  } catch (error) {
    if (!attempted || !pending) throw error;
    // Pi may already be running. Do not retry, delete the only receipt or
    // close the tab on a lost acknowledgement.
    remember({ ...pending, cleanup: 'unconfirmed', end: 0, reason: 'submission_unconfirmed' });
    return { status: 'unconfirmed', reason: 'submission_unconfirmed', receipt: pending.receipt, pane };
  } finally {
    await release?.();
    if (!submitted) connection?.client.destroy();
    if (!attempted) {
      if (pending) forget(pending.receipt);
      if (!previous) await close(host, target, 0);
    }
  }
}

async function finish(host: PiTerminal, bound: Pointer, connection: Awaited<ReturnType<typeof channel>>, keep: boolean, wake?: string) {
  const { path, pi: target, target: { anchor, model } } = bound;
  let end = 0, answerHash: string | undefined;
  let reason: string | undefined;
  let cleanup: 'unconfirmed' | 'kept' | 'closed' = 'unconfirmed';
  try {
    // A retried provider request can emit several low-level agent starts.
    let event;
    do { event = await connection.next(); } while (event === 'started');
    check(event === 'settled', 'pi_turn_unconfirmed');
    try {
      const result = await piReply(path, anchor, async size => { end = size; }, model);
      answerHash = digest(result);
    } catch (error) {
      const failure = error instanceof PiReplyError ? error : undefined;
      reason = failure?.message ?? 'reply_unverified';
      if (failure?.failedEnd === undefined) {
        end = await failedTurnEnd(path, anchor);
        cleanup = 'kept';
        return;
      }
      end = failure.failedEnd;
    }
    // Persist verified proof before attempting cleanup.
    if (answerHash) remember({ ...bound, end, answerHash, cleanup: 'pending' });
    if (keep) cleanup = 'kept';
    else {
      await close(host, target, end);
      cleanup = 'closed';
    }
  } catch (error) {
    // A draft is user work. Leave the receipt usable for an explicit close later.
    if (error instanceof Error && error.message === 'draft_present') {
      reason = 'draft_present';
      cleanup = 'kept';
    } else {
      // A crashed Pi can take a moment to return to its original shell.
      for (const delay of [0, 200, 800]) {
        if (delay) await sleep(delay);
        try {
          await close(host, target);
          cleanup = 'closed';
          break;
        } catch { /* Never force-close a live or unverified session. */ }
      }
    }
  } finally {
    connection.client.destroy();
    let delivered = false;
    try { delivered = !!pointer(bound.receipt).delivered; } catch { /* Missing receipt means already consumed. */ }
    remember({ ...bound, end, answerHash, cleanup, reason, ...(delivered && { delivered }) });
    if (wake) {
      await sleep(5000);
      wakeIfPending(bound.receipt, answerHash ? 'result' : 'unconfirmed', wake, () => pointer(bound.receipt));
    }
  }
}
