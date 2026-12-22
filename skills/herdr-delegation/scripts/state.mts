// Private, parent-scoped files. A project cannot select the directory.
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const digest = (value: string) => createHash('sha256').update(value).digest('hex');

const root = join(homedir(), '.herdr-delegation');

function available(dir: string, create = false) {
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) throw Error('unsafe_recovery_directory');
  return true;
}

// Deny-only facts follow a native session across pane/cwd changes. No prompt,
// answer or reusable credential is written. Exclusive creation arbitrates races.
export function sessionMarker(kind: 'delegated' | 'spent', identity: string) {
  const path = join(root, kind + '-' + digest(identity));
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

export function parentState(pane = process.env.HERDR_PANE_ID, session?: string) {
  const scope = [process.env.HERDR_SOCKET_PATH, pane, process.cwd(), session];
  const directory = join(root, digest(JSON.stringify(scope)));
  const ready = (create = false) => available(root, create) && available(directory, create);
  const file = (key: string) => {
    if (!/^[a-f0-9]{64}$/.test(key)) throw Error('invalid_state_key');
    return join(directory, key);
  };
  return {
    receipts() { return ready() ? readdirSync(directory).filter(k => /^[a-f0-9]{64}$/.test(k)) : []; },
    write(key: string, data: unknown) {
      ready(true);
      const tmp = join(directory, '.' + randomUUID());
      writeFileSync(tmp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
      renameSync(tmp, file(key));
    },
    read(key: string) {
      if (!ready()) return;
      const path = file(key);
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (!stat) return;
      if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.size > 16384 || (stat.mode & 0o077)) throw Error('receipt_damaged');
      return JSON.parse(readFileSync(path, 'utf8'));
    },
    remove(key: string) {
      if (ready() && lstatSync(file(key), { throwIfNoEntry: false })) unlinkSync(file(key));
    },
  };
}
