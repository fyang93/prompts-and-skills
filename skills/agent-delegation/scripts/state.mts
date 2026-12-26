// Private, parent-scoped files. A project cannot select the directory.
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export const cancelTimeoutMs = 15000;
const root = join(homedir(), '.agent-delegation');

function available(dir: string, create = false) {
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) throw Error('unsafe_recovery_directory');
  return true;
}

export type RootSession = { agent: string; id: string };

// Session markers follow a native session across pane/cwd changes. No prompt,
// answer or reusable credential is written. Exclusive creation arbitrates races.
export function sessionMarker(kind: 'delegated', identity: string) {
  const name = kind + '-' + digest(identity);
  const path = join(root, name);
  return {
    exists: () => available(root) && !!lstatSync(path, { throwIfNoEntry: false }),
    // Absent = not marked; an old empty marker is delegated without a known root.
    binding(): RootSession | null | undefined {
      if (!this.exists()) return undefined;
      const raw = readFileSync(path, 'utf8');
      if (!raw) return null;
      const saved = JSON.parse(raw);
      if (typeof saved?.agent !== 'string' || typeof saved.id !== 'string') throw Error('invalid_session_marker');
      return saved;
    },
    claim(binding: RootSession | null = null) {
      available(root, true);
      try { writeFileSync(path, binding ? JSON.stringify(binding) : '', { flag: 'wx', mode: 0o600 }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        return false;
      }
      return true;
    },
  };
}

// Exclusive bind, not a message channel. On Linux the kernel drops the name
// even on SIGKILL, so a new collector can recover without deleting stale locks.
export async function guardSession(path: string) {
  const id = digest(resolve(path));
  if (process.platform !== 'linux') {
    console.error('Experimental Pi locking outside Linux: a crash can leave the pane busy.');
  }
  const key = process.platform === 'linux' ? '\0hd-' + id : '/tmp/hd-' + id + '.sock';
  const guard = createServer(socket => socket.destroy());
  try {
    guard.listen(key);
    await once(guard, 'listening');
  } catch (error) {
    throw new Error((error as NodeJS.ErrnoException).code === 'EADDRINUSE' ? 'pane_busy' : 'guard_unavailable');
  }
  return () => new Promise<void>(resolve => guard.close(() => resolve()));
}

// Each delegated session has one inbox per terminal. Partition keys by
// directory: only the count of unfinished work spans those partitions.
function inbox(session: string) {
  const socket = process.env.HERDR_SOCKET_PATH || process.env.TERN_PANE_SOCKET;
  return join(root, 'pi-' + digest(JSON.stringify([socket, session])));
}

export function pendingChildren(session: string) {
  const dir = inbox(session);
  if (!available(root) || !available(dir)) return 0;
  const names = new Set(readdirSync(dir));
  let count = 0;
  for (const name of names) {
    if (/^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(name) && !names.has(name + '.ack')) count++;
  }
  return count;
}

export function parentState(pane = process.env.HERDR_PANE_ID, session?: string) {
  if (session?.endsWith('.jsonl') && sessionMarker('delegated', session).exists())
    return storage(inbox(session), digest(process.cwd()) + '.');
  const scope = digest(JSON.stringify([process.env.HERDR_SOCKET_PATH, pane, process.cwd(), session]));
  return storage(join(root, scope));
}

// One active grant per session and target. Never store the user's words.
const grants = join(root, 'grants');
export const sessionGrants = storage(grants);

// Serialize short read-modify-write operations across detached launchers.
// A stale first submission must not overwrite a concurrent revoke.
export async function lockGrant(key: string) {
  for (let attempt = 0; ; attempt++) {
    try { return await guardSession(join(grants, key)); }
    catch (error) {
      if (!(error instanceof Error) || error.message !== 'pane_busy' || attempt >= 20) throw error;
      await sleep(10);
    }
  }
}

function storage(directory: string, prefix = '') {
  const ready = (create = false) => available(root, create) && available(directory, create);
  const file = (dir: string, key: string) => {
    if (!/^[a-f0-9]{64}$/.test(key)) throw Error('invalid_state_key');
    return join(dir, prefix + key);
  };
  const readFile = (path: string) => {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.size > 16384 || (stat.mode & 0o077)) throw Error('receipt_damaged');
    try { return JSON.parse(readFileSync(path, 'utf8')); }
    catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      // A concurrent collector can retire the file between lstat and read.
    }
  };
  const names = () => ready() ? readdirSync(directory).filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)) : [];
  const unlink = (path: string) => {
    try { unlinkSync(path); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; }
  };
  return {
    receipts(archives = false) {
      const keys = names().map(k => archives ? k.replace(/\.resume$/, '') : k);
      return [...new Set(keys.filter(k => /^[a-f0-9]{64}$/.test(k)))];
    },
    write(key: string, data: unknown) {
      ready(true);
      const tmp = join(directory, '.' + randomUUID());
      writeFileSync(tmp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
      renameSync(tmp, file(directory, key));
    },
    // Each caller owns one short-lived request. A refusal is a reply to
    // that request, never a permanent property of the running task.
    requestCancel(key: string) {
      const path = file(directory, key) + '.cancel.' + randomUUID();
      writeFileSync(path, '', { flag: 'wx', mode: 0o600 });
      return { refusal: () => readFileSync(path, 'utf8'), clear: () => unlink(path) };
    },
    cancelRequests(key: string) {
      const active = (path: string) => {
        const stat = lstatSync(path, { throwIfNoEntry: false });
        return stat?.isFile() && !stat.size && Date.now() - stat.mtimeMs < cancelTimeoutMs;
      };
      const paths = names().filter(n => n.startsWith(key + '.cancel.'))
        .map(n => join(directory, prefix + n)).filter(active);
      if (!paths.length) return;
      return {
        active: () => paths.some(active),
        refuse(reason: string) {
          for (const path of paths) {
            // Do not recreate a request whose caller already timed out.
            try { writeFileSync(path, reason, { flag: 'r+' }); }
            catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
          }
        },
      };
    },
    // ACK and lifecycle have different writers. The ACK is monotonic; a
    // collector must never overwrite a finalizer's newer proof or cleanup.
    acknowledge(key: string) {
      const path = file(directory, key);
      if (!ready()) return;
      try { writeFileSync(path + '.ack', '', { flag: 'wx', mode: 0o600 }); }
      catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err; }
      if (!lstatSync(path, { throwIfNoEntry: false })) unlink(path + '.ack');
    },
    archive(key: string) {
      const path = file(directory, key);
      try { renameSync(path, path + '.resume'); }
      catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; }
      unlink(path + '.ack');
    },
    archived(key: string) {
      if (!ready()) return;
      const saved = readFile(file(directory, key) + '.resume');
      if (saved) return { ...saved, delivered: true };
    },
    prune(cutoff: number) {
      for (const name of names()) {
        if (!/^[a-f0-9]{64}\.(?:resume|cancel\.[a-f0-9-]+)$/.test(name)) continue;
        const path = join(directory, prefix + name);
        try {
          if (lstatSync(path).mtimeMs < cutoff) unlinkSync(path);
        } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; }
      }
    },
    read(key: string) {
      if (!ready()) return;
      const path = file(directory, key);
      const saved = readFile(path);
      // A waiter or synchronous launcher can still be observing the receipt
      // after cancellation took it out of pending. Never revive old replies.
      if (!saved) {
        const archived = this.archived(key);
        if (archived?.cancelled) return archived;
      }
      if (saved && lstatSync(path + '.ack', { throwIfNoEntry: false })) saved.delivered = true;
      if (!saved && prefix && readdirSync(directory).some(n => n.endsWith('.' + key) || n.endsWith('.' + key + '.resume'))) {
        if (!lstatSync(path + '.resume', { throwIfNoEntry: false })) throw Error('wrong_directory');
      }
      return saved;
    },
    remove(key: string) {
      if (!ready()) return;
      const path = file(directory, key);
      unlink(path);
      unlink(path + '.resume');
      unlink(path + '.ack');
    },
  };
}
