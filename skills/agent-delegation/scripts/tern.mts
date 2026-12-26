import { execFile } from 'node:child_process';
import { closeSync, openSync, readSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { digest } from './state.mts';
import { piSize } from './pi-reply.mts';
import type { PiTerminal } from './pi-task.mts';

const exec = promisify(execFile);
const env = process.env;
const cwd = process.cwd();
type Tab = { id: number; blocks: { id: number; command: string; exited: number | null }[] };
function check(value: unknown, code: string): asserts value {
  if (!value) throw Error(code);
}

async function tern(command: string, ...args: string[]) {
  try {
    const { stdout } = await exec('tern', [command, '--json', ...args], { timeout: 10000, maxBuffer: 8 << 20 });
    return JSON.parse(stdout);
  } catch { throw Error('tern_failed'); }
}

async function sessions() {
  return (await tern('ls') as { sessions: { id: number; tabs: Tab[] }[] }).sessions;
}

export async function resources(workspace: string) {
  const tabs = (await sessions()).find(s => String(s.id) === workspace)?.tabs ?? [];
  return new Map(tabs.flatMap(t => t.blocks.map(b =>
    [String(b.id), { state: b.exited === null ? 'present' : 'exited' }] as const)));
}

async function locate(pane: string) {
  for (const session of await sessions()) for (const tab of session.tabs) {
    const block = tab.blocks.find(b => String(b.id) === pane);
    if (block) return { session: session.id, tab: tab.id, block };
  }
}

// Shell sessions, forwarded identities and stale inherited PI_* variables
// are not enough to identify a caller.
export async function ternParent() {
  const { TERN_PANE: pane, TERN_PANE_SOCKET: socket, PI_SESSION_FILE: path, PI_SESSION_ID: id } = env;
  check(pane && /^\d+$/.test(pane) && socket && isAbsolute(socket), 'local_tern_required');
  check(env.PI_CODING_AGENT === 'true' && path && isAbsolute(path) && path.endsWith('.jsonl') && id, 'pi_session_required');
  const [{ hops }, { foreground }, current] = await Promise.all([
    tern('whoami'), tern('process', pane), locate(pane),
  ]);
  check(hops?.length === 1 && hops[0].method === 'local', 'local_tern_required');
  check(current && foreground?.name === 'pi' && foreground.pid > 0, 'pi_parent_required');
  const header = Buffer.alloc(16384);
  check(piSize(path) > 0, 'pi_session_required');
  const fd = openSync(path, 'r');
  try {
    const [line] = header.toString('utf8', 0, readSync(fd, header)).split('\n');
    const session = JSON.parse(line);
    check(session.type === 'session' && session.id === id, 'pi_session_required');
  } finally { closeSync(fd); }
  return { pane_id: 'tern:' + digest(JSON.stringify([socket, pane, foreground.pid, id])),
    workspace_id: String(current.session), agent_session: { agent: 'pi', source: 'tern:pi', kind: 'path', value: path } };
}

export const ternTerminal: PiTerminal = {
  async inUse(path, id) {
    return (await sessions()).some(s => s.tabs.some(t =>
      t.blocks.some(b => b.exited === null && (b.command?.includes(path) || b.command?.includes(id)))));
  },
  async open(session, title, name, id, socket, args) {
    const { tab, block } = await tern('new', 'tab', session, '--cwd', cwd, '--', 'exec', 'env',
      ...['HOME', 'PATH', 'PI_CODING_AGENT_DIR', 'PI_CODING_AGENT_SESSION_DIR'].flatMap(k => env[k] ? [k + '=' + env[k]] : []),
      'pi', ...args);
    check(Number.isSafeInteger(tab) && Number.isSafeInteger(block) && String(block) !== env.TERN_PANE, 'invalid_tab');
    return { tab, pane: String(block), id, socket, name, pid: 0 };
  },
  async label(target, title) { await tern('rename', target.pane, title); },
  async inspect(target) {
    const current = await locate(target.pane);
    if (!current) return 'gone';
    check(current.tab === target.tab && current.block.command?.includes(target.id) &&
      current.block.command.includes(target.socket), 'identity_changed');
    if (current.block.exited !== null) return 'exited';
    const { foreground } = await tern('process', target.pane);
    check(foreground?.name === 'pi' && foreground.pid > 0, 'foreground_unconfirmed');
    return foreground.pid;
  },
  async close(pane) {
    await tern('close', pane);
    check(!await locate(pane), 'close_unconfirmed');
  },
};
