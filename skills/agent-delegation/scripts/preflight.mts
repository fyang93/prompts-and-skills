// A live breaker, not a second source of account state. A reset, a top-up
// or a changed login takes effect at the next dispatch, even in another parent.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface, type Interface } from 'node:readline';
import type { Writable } from 'node:stream';
import { future, type Failure } from './failures.mts';

// Bound the process group and the whole exchange, not each notification.
// Wrappers can exit first, leaving a child holding stdout open.
async function probe<T>(name: string, args: string[],
  read: (lines: Interface, stdin: Writable, closed: Promise<number | null>) => Promise<T>) {
  const child = spawn(name, args, { detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const lines = createInterface({ input: child.stdout });
  let stopped = false, bytes = 0;
  function stop() {
    if (stopped) return;
    stopped = true;
    lines.close();
    child.stdin.destroy();
    child.stdout.destroy();
    if (child.pid) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already gone */ }
    }
  }
  const timer = setTimeout(stop, 7000);
  child.on('error', stop);
  child.stdin.on('error', stop);
  child.stdout.on('data', chunk => { if ((bytes += chunk.length) > 1024 * 1024) stop(); });
  try {
    const closed = new Promise<number | null>(resolve => child.once('close', resolve));
    const result = await read(lines, child.stdin, closed);
    if (!stopped) return result;
  } finally {
    clearTimeout(timer);
    stop();
  }
}

async function agy(model?: string): Promise<Failure | undefined> {
  if (!model) model = JSON.parse(readFileSync(join(homedir(), '.gemini/antigravity-cli/settings.json'), 'utf8')).model;
  if (!model) return;
  const pool = /^(gemini[ -]|orchestrator \()/i.test(model) ? 'gemini'
    : /^(claude[ -]|gpt[ -])/i.test(model) ? '3p' : undefined;
  if (!pool) return;
  const stdout = await probe('agy', ['usage', '--json'], async (lines, stdin, closed) => {
    stdin.end();
    const output = [];
    for await (const line of lines) output.push(line);
    if (await closed === 0) return output.join('\n');
  });
  if (!stdout) return;
  const { command, status } = JSON.parse(stdout);
  if (status !== 'SUCCESS' || command.name !== 'usage') return;
  const buckets = command.data.groups.flatMap((group: { buckets: unknown[] }) => group.buckets);
  let denied: Failure | undefined;
  for (const window of ['5h', 'weekly']) {
    const quota = pool + '-' + window;
    const matched = buckets.filter((b: { id: string }) => b.id === quota);
    if (matched.length > 1) return;
    const b = matched[0];
    if (b?.remaining_fraction !== 0 || b.window !== window) continue;
    const resetAt = future(Date.parse(b.reset_time));
    if (resetAt && (!denied?.resetAt || resetAt > denied.resetAt))
      denied = { reason: 'quota_exhausted', quota, resetAt };
  }
  return denied;
}

// Read-only app-server stdio. No thread, prompt or daemon.
async function codex(model?: string): Promise<Failure | undefined> {
  return probe<Failure | undefined>('codex', ['app-server', '--stdio'], async (lines, stdin) => {
    const replies = lines[Symbol.asyncIterator]();
    async function request(id: number, method: string, params = {}) {
      stdin.write(JSON.stringify({ id, method, params }) + '\n');
      for (;;) {
        const { done, value } = await replies.next();
        if (done) throw Error('no_reply');
        const row = JSON.parse(value);
        if (row.id !== id) continue;
        if (!row.result || row.error) throw Error('no_result');
        return row.result;
      }
    }
    const init = await request(1, 'initialize', { clientInfo: { name: 'agent-delegation', version: '1' } });
    if (init.codexHome !== join(homedir(), '.codex')) return;
    stdin.write('{"method":"initialized"}\n');
    const { config } = await request(2, 'config/read', { cwd: process.cwd() });
    if (!config || config.profile || (config.model_provider ?? 'openai') !== 'openai' ||
        (model && model !== config.model)) return;
    if ((await request(3, 'account/read')).account?.type !== 'chatgpt') return;
    const data = await request(4, 'account/rateLimits/read');
    const limit = data.rateLimits;
    // 100% can be rounded or covered by credits. Never infer denial from it.
    if (!data.accountId || data.ordinaryUsageAllowed !== false || limit?.limitId !== 'codex' ||
        Object.keys(data.rateLimitsByLimitId ?? {}).join() !== 'codex' ||
        limit.credits?.hasCredits !== false || limit.credits.unlimited !== false) return;
    const reason = limit.rateLimitReachedType?.endsWith('_credits_depleted') ? 'insufficient_balance' : 'quota_exhausted';
    const resets = [limit.primary, limit.secondary].filter(w => w?.usedPercent >= 100).map(w => w.resetsAt * 1000);
    return { reason, quota: 'codex', resetAt: future(Math.max(...resets)) };
  });
}

export async function preflight(kind: string, model?: string): Promise<Failure | undefined> {
  // Only the local default account/configuration. A helper with a different
  // HOME or an alternate provider may not represent the new Herdr shell.
  const env = process.env;
  if (!env.HERDR_SOCKET_PATH?.startsWith(join(homedir(), '.config/herdr/'))) return;
  try {
    if (kind === 'agy' && !env.GEMINI_API_KEY && !env.GOOGLE_API_KEY && !env.GOOGLE_APPLICATION_CREDENTIALS &&
        !env.ANTIGRAVITY_HOME && !env.AGY_HOME) return await agy(model);
    if (kind === 'codex' && !env.OPENAI_API_KEY && !env.CODEX_API_KEY && !env.OPENAI_BASE_URL &&
        (!env.CODEX_HOME || env.CODEX_HOME === join(homedir(), '.codex'))) return await codex(model);
  } catch { /* Inconclusive is not a refusal. Preserve normal interactive delivery. */ }
}
