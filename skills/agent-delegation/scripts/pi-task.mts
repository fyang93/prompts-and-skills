import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { lstatSync, mkdtempSync, rmdirSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Grant } from './policy.mts';
import { digest, guardSession, pendingChildren, sessionMarker } from './state.mts';
import { forget, pointer, remember, replay, verify, type Pointer, type PiTab } from './pi-recovery.mts';
import { failedTurnEnd, piAnchor, piReply, PiReplyError, piSize } from './pi-reply.mts';
import { wakeIfPending, wakeSession } from './wake.mts';

export type PiTerminal = {
  inUse(path: string, id: string): Promise<boolean>;
  open(session: string, title: string, name: string, id: string, socket: string, args: string[]): Promise<PiTab>;
  label?(target: PiTab, title: string): Promise<void>;
  inspect(target: PiTab, path?: string): Promise<number | 'exited' | 'gone'>;
  close(pane: string): Promise<void>;
};
type Submission = { name: string; title?: string; model?: string; task: string; native: string[]; options?: string[]; keep?: boolean; receipt?: string };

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
      return { path: hello.path as string, client, next, model: hello.model as string, thinking: hello.thinking as string };
    } catch (error) {
      client.destroy();
      throw error;
    }
  }
}

export async function controlPi(host: PiTerminal, saved: Pointer, steer?: { task: string; confirm: () => Promise<void> }) {
  check(!saved.cancelled && saved.pi, 'not_running');
  const { client, next, path, model, thinking } = await channel(host, saved.pi);
  try {
    check(path === saved.path && saved.pi.pane === saved.target.pane, 'identity_changed');
    if (steer) {
      check(saved.resume?.model === model && saved.resume?.thinking === thinking, 'settings_changed');
      await steer.confirm();
      client.write(JSON.stringify({ steer: saved.receipt, task: steer.task }) + '\n');
      const reply = await next();
      check(reply === 'queued', ['draft_present', 'user_active', 'not_running', 'steer_limit', 'invalid_task'].includes(reply) ? reply : 'steer_unconfirmed');
      return;
    }
    client.write(JSON.stringify({ cancel: saved.receipt }) + '\n');
    const ack = await next();
    check(ack === 'cancelling', ['draft_present', 'user_active', 'not_running'].includes(ack) ? ack : 'cancel_unconfirmed');
  } finally { client.destroy(); }
}

function removeSocket(socket: string) {
  check(/^\/tmp\/pi-delegate-[\w-]+\/channel$/.test(socket), 'invalid_channel');
  rmSync(socket, { force: true });
  try { rmdirSync(dirname(socket)); } catch { /* The child may already have removed it. */ }
}

async function close(host: PiTerminal, target: PiTab, size?: number) {
  let status = await host.inspect(target);
  if (typeof status === 'number') {
    check(size !== undefined, 'close_unconfirmed');
    const { client, next } = await channel(host, target);
    try {
      client.write(JSON.stringify({ size, close: target.shell ? 'check' : 'exit' }) + '\n');
      const result = await next();
      check(result === 'closing', result === 'draft_present' ? result : 'close_unconfirmed');
    } finally { client.destroy(); }
    // Tern can keep an exited block. Herdr closes the dedicated pane directly.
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

function stamp(path: string) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  check(stat && stat.isFile(), 'session_missing');
  return [stat.dev, stat.ino, stat.size, stat.ctimeNs].join(':');
}

const taskTitle = (job: Submission) => job.title ?? 'Pi task ' + job.name.slice(-8);

async function launch(host: PiTerminal, job: Submission, session: string, prior?: Pointer) {
  const id = prior?.pi.id ?? randomUUID();
  const socket = join(mkdtempSync('/tmp/pi-delegate-'), 'channel');
  const title = taskTitle(job);
  const location = prior ? ['--session', prior.path] : ['--session-id', id];
  const args = [...location, '-e', join(import.meta.dirname, 'pi-bridge.ts'),
    '--delegation-socket', socket, ...job.native];
  try {
    return await host.open(session, title, job.name, id, socket, args);
  } catch (error) {
    removeSocket(socket);
    throw error;
  }
}

export async function collect(host: PiTerminal, receipt: string, keep = false, closing = false, direct = false) {
  const answer = await replay(receipt, direct);
  if (!closing && (answer.status === 'unconfirmed' || ('reason' in answer && answer.reason === 'draft_present'))) return answer;
  if (answer.cleanup !== 'kept') {
    check(!closing, 'not_kept');
    return answer;
  }
  const saved = pointer(receipt);
  check(saved.pi && saved.cleanup === 'kept', 'not_kept');
  if (!keep) {
    const release = await guardSession(saved.path);
    try {
      const current = pointer(receipt);
      check(current.cleanup === 'kept', 'not_kept');
      check(!closing || !current.answerHash || current.delivered, 'reply_uncollected');
      await close(host, saved.pi, saved.end);
      if (closing) return { status: 'closed', pane: saved.target.pane, receipt };
      remember({ ...current, cleanup: 'closed', closedAt: Date.now() });
    } catch (error) {
      if (!closing && error instanceof Error && error.message === 'draft_present') {
        return { ...answer, reason: 'draft_present' };
      }
      throw error;
    } finally { await release(); }
    answer.cleanup = 'closed';
  }
  return answer;
}

export async function submit(host: PiTerminal, job: Submission, session: string, grant: Grant, confirm: () => Promise<void>) {
  const { name, model, task } = job;
  const prior = job.receipt ? pointer(job.receipt, true) : undefined;
  const release = prior ? await guardSession(prior.path) : undefined;
  let target: PiTab | undefined;
  const restore = prior?.cleanup === 'closed';
  const size = prior?.end ?? 0;
  let connection: Awaited<ReturnType<typeof channel>> | undefined;
  let pending: Pointer | undefined;
  let attempted = false;
  let submitted = false;
  try {
    if (prior) {
      // Re-read after taking the lock: another ask may have spent the receipt.
      const current = pointer(prior.receipt, true);
      check(current.cleanup === prior.cleanup && (restore || prior.cleanup === 'kept') &&
        prior.answerHash && prior.pi, 'not_resumable');
      check(current.delivered, 'reply_uncollected');
      check(prior.resume?.stamp && stamp(prior.path) === prior.resume.stamp, 'session_changed');
      await verify(prior);
      if (restore) check(!await host.inUse(prior.path, prior.pi.id), 'session_in_use');
    }
    target = prior && !restore ? prior.pi : await launch(host, job, session, prior);
    const { pane } = target;
    connection = await channel(host, target, !prior || restore);
    const { client, next, path } = connection;
    if (!prior || restore) await host.label?.(target, taskTitle(job));
    check(!prior || (prior.path === path && stamp(path) === prior.resume?.stamp), 'session_changed');
    const options = job.options ?? [];
    const resume = { options, model: connection.model, thinking: connection.thinking };
    check(!prior || (resume.model === prior.resume?.model && resume.thinking === prior.resume?.thinking), 'settings_changed');
    const anchor = piAnchor(path, task, size);
    const hash = digest(JSON.stringify([grant, target, path, anchor, model])).slice(0, 24);
    const receipt = [name, 'pi', anchor, hash, model && Buffer.from(model).toString('base64url')].filter(Boolean).join('.');
    const wake = wakeSession(process.env, grant.cross !== true);
    pending = { receipt, path, target: { pane, name, anchor, model }, pi: target, resume, cleanup: 'pending',
      ownerPid: process.pid, workspace: session, wake: !!wake };
    sessionMarker('delegated', path).claim(grant.root);
    remember(pending);
    await confirm();
    check(piSize(path) === size && (!prior || stamp(path) === prior.resume?.stamp), 'session_changed');
    attempted = true;
    client.write(JSON.stringify({ receipt, task, model: model ?? resume.model, thinking: resume.thinking, size }) + '\n');
    const ack = await next();
    if (ack === 'not_ready') {
      attempted = false;
      throw Error('not_ready');
    }
    check(ack === 'started', 'submission_unconfirmed');
    submitted = true;
    client.setTimeout(0);
    void finish(host, pending, connection, !!job.keep, wake);
    return { status: 'submitted', receipt, pane, wake: !!wake };
  } catch (error) {
    if (!attempted || !pending) {
      if (target && error instanceof Error) Object.assign(error, { pane: target.pane });
      throw error;
    }
    // Pi may already be running. Do not retry, delete the only receipt or
    // close the tab on a lost acknowledgement.
    remember({ ...pending, cleanup: 'unconfirmed', end: 0, reason: 'submission_unconfirmed' });
    return { status: 'unconfirmed', reason: 'submission_unconfirmed', receipt: pending.receipt, pane: pending.target.pane };
  } finally {
    // The prior receipt stays locked until the bridge responds. A definite
    // rejection leaves it usable; a lost acknowledgement must retire it.
    if (prior && attempted) forget(prior.receipt);
    await release?.();
    if (!submitted) connection?.client.destroy();
    if (!attempted) {
      if (pending) forget(pending.receipt);
      if (target && (!prior || restore)) {
        await close(host, target, size);
      }
    }
  }
}

async function finish(host: PiTerminal, bound: Pointer, connection: Awaited<ReturnType<typeof channel>>, keep: boolean, wake?: string) {
  const { path, pi: target, target: { anchor, model } } = bound;
  let end = 0, answerHash: string | undefined;
  let reason: string | undefined;
  let aborted = false;
  let cleanup: 'unconfirmed' | 'kept' | 'closed' = 'unconfirmed';
  try {
    // A retried provider request can emit several low-level agent starts.
    let event;
    for (;;) {
      event = await connection.next();
      if (event === 'started') continue;
      if (!/^steer:[a-f0-9]{24}$/.test(event)) break;
      (bound.steers ??= []).push(event.slice(6));
    }
    if (event === 'user_active') {
      reason = 'user_active';
      cleanup = 'kept';
      return;
    }
    aborted = event === 'cancelled';
    check(aborted || event === 'settled', 'pi_turn_unconfirmed');
    try {
      const result = await piReply(path, anchor, async size => { end = size; }, model, false, bound.steers);
      answerHash = digest(result);
    } catch (error) {
      const failure = error instanceof PiReplyError ? error : undefined;
      reason = failure?.message ?? 'reply_unverified';
      if (failure?.failedEnd === undefined) {
        end = await failedTurnEnd(path, anchor, false, bound.steers);
        if (!aborted) {
          cleanup = 'kept';
          return;
        }
      } else end = failure.failedEnd;
    }
    // Persist verified proof before attempting cleanup.
    if (answerHash) {
      if (bound.resume) bound.resume.stamp = stamp(path);
      bound.pendingChildren = pendingChildren(path);
      remember({ ...bound, end, answerHash, cleanup: 'pending' });
    }
    if (keep && (!aborted || answerHash)) cleanup = 'kept';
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
    if (aborted && !answerHash && cleanup === 'unconfirmed') reason = 'close_unconfirmed';
    if (aborted && !answerHash && cleanup === 'closed') {
      remember({ ...bound, end, cleanup, cancelled: true });
      return;
    }
    remember({ ...bound, end, answerHash, cleanup, reason, ...(cleanup === 'closed' && { closedAt: Date.now() }) });
    if (wake) {
      await sleep(5000);
      wakeIfPending(bound.receipt, answerHash ? 'result' : 'unconfirmed', wake, () => pointer(bound.receipt));
    }
  }
}
