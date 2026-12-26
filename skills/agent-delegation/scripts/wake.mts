// Optional metadata-only wake notification via pi-wake's session inbox.
// Never store prompts, answers or instructions; never inject into a terminal.
import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { digest } from './state.mts';

const outcomes = ['result', 'failed', 'unconfirmed'] as const;
type Outcome = typeof outcomes[number];
const sessionPattern = /^[A-Za-z0-9_-]{1,128}$/;

export function wakeSession(env: NodeJS.ProcessEnv = process.env, parentIsPi = true): string | undefined {
  if (!parentIsPi) return undefined;
  const session = env.PI_SESSION_ID;
  if (!session || !sessionPattern.test(session)) return undefined;
  if (env.PI_WAKE_ACTIVE_SESSION !== session) return undefined;
  return session;
}

export function wakeEnabled(env: NodeJS.ProcessEnv = process.env, parentIsPi = true): boolean {
  return wakeSession(env, parentIsPi) !== undefined;
}

function eventPath(receipt: string, session: string, env: NodeJS.ProcessEnv) {
  const root = env.XDG_CACHE_HOME || join(homedir(), '.cache');
  return join(root, 'pi-wake', 'inbox', session, digest(receipt).slice(0, 32) + '.json');
}

export function withdrawWake(receipt: string, env: NodeJS.ProcessEnv = process.env) {
  const session = wakeSession(env);
  if (!session) return;
  try { unlinkSync(eventPath(receipt, session, env)); }
  catch { /* Already dispatched, absent or inaccessible. Never fail collection. */ }
}

export function publishWake(
  receipt: string,
  outcome: Outcome,
  session?: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const active = wakeSession(env);
  if (!active || (session !== undefined && session !== active)) return false;
  if (!outcomes.includes(outcome)) return false;
  const path = eventPath(receipt, active, env);
  const dir = dirname(path);
  const tmp = join(dir, '.' + randomUUID());
  const event = {
    source: 'agent-delegation',
    kind: outcome,
    count: 1,
    time: Math.floor(Date.now() / 1000),
  };
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(tmp, JSON.stringify(event), { flag: 'wx', mode: 0o600 });
    renameSync(tmp, path);
    return true;
  } catch {
    try { unlinkSync(tmp); } catch { /* Best-effort temp cleanup. */ }
    return false;
  }
}

// A collector can retire the receipt between the first read and atomic rename.
// Whichever side finishes last must remove the now-stale inbox entry.
export function wakeIfPending(receipt: string, outcome: Outcome, session: string,
  read: () => { delivered?: boolean } | undefined, env: NodeJS.ProcessEnv = process.env) {
  const pending = () => {
    try {
      const latest = read();
      return latest && !latest.delivered;
    } catch { return false; } // Pi throws for a forgotten receipt.
  };
  if (pending() && publishWake(receipt, outcome, session, env) && !pending()) withdrawWake(receipt, env);
}
