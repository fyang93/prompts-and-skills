// Private, parent-scoped files. A project cannot select the directory.
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const digest = (value: string) => createHash('sha256').update(value).digest('hex');

const root = join(homedir(), '.agent-delegation');

function available(dir: string, create = false) {
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) throw Error('unsafe_recovery_directory');
  return true;
}

// Session markers follow a native session across pane/cwd changes. No prompt,
// answer or reusable credential is written. Exclusive creation arbitrates races.
export function sessionMarker(kind: 'delegated', identity: string) {
  const name = kind + '-' + digest(identity);
  const path = join(root, name);
  return {
    exists: () => available(root) && !!lstatSync(path, { throwIfNoEntry: false }),
    claim() {
      available(root, true);
      try { writeFileSync(path, '', { flag: 'wx', mode: 0o600 }); }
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
export async function guardPane(pane: string, socket = process.env.HERDR_SOCKET_PATH) {
  const id = digest(JSON.stringify([socket, pane]));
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

export function parentState(pane = process.env.HERDR_PANE_ID, session?: string) {
  const scope = digest(JSON.stringify([process.env.HERDR_SOCKET_PATH, pane, process.cwd(), session]));
  return storage(join(root, scope));
}

// One active grant per session and target. Never store the user's words.
export const sessionGrants = storage(join(root, 'grants'));

function storage(directory: string) {
  const ready = (create = false) => available(root, create) && available(directory, create);
  const file = (dir: string, key: string) => {
    if (!/^[a-f0-9]{64}$/.test(key)) throw Error('invalid_state_key');
    return join(dir, key);
  };
  const readFile = (dir: string, key: string) => {
    const path = file(dir, key);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.size > 16384 || (stat.mode & 0o077)) throw Error('receipt_damaged');
    return JSON.parse(readFileSync(path, 'utf8'));
  };
  return {
    receipts() {
      return ready() ? readdirSync(directory).filter(k => /^[a-f0-9]{64}$/.test(k)) : [];
    },
    write(key: string, data: unknown) {
      ready(true);
      const tmp = join(directory, '.' + randomUUID());
      writeFileSync(tmp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
      renameSync(tmp, file(directory, key));
    },
    read(key: string) {
      if (ready()) return readFile(directory, key);
    },
    remove(key: string) {
      if (ready() && lstatSync(file(directory, key), { throwIfNoEntry: false })) unlinkSync(file(directory, key));
    },
  };
}
