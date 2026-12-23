// Optional metadata-only wake notification via pi-wake's session inbox.
// Never store prompts, answers or instructions; never inject into a terminal.
import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { digest } from './state.mts';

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

export function publishWake(
  receipt: string,
  outcome: 'result' | 'unconfirmed',
  session?: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const active = wakeSession(env);
  if (!active || (session !== undefined && session !== active)) return false;
  if (outcome !== 'result' && outcome !== 'unconfirmed') return false;
  const root = join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'pi-wake');
  const dir = join(root, 'inbox', active);
  const path = join(dir, digest(receipt).slice(0, 32) + '.json');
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
