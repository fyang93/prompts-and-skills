import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { piPath } from './pi-reply.mts';
import type { PiTerminal } from './pi-task.mts';

type Session = { agent: string; kind: string; source: string; value: string };
type Agent = {
  name: string; agent: string; cwd: string; pane_id: string;
  agent_session?: Session; interactive_ready: boolean; agent_status: string;
};
export type Pane = { pane_id: string; terminal_id?: string; tab_id?: string; workspace_id?: string; agent_session?: Session };
type CreatedTab = {
  tab: { tab_id: string; workspace_id: string; pane_count: number; focused: boolean };
  root_pane: Pane & { focused: boolean; cwd: string };
};
type ProcessInfo = {
  pane_id: string; shell_pid: number; foreground_process_group_id: number;
  foreground_processes: { pid: number; name: string }[];
};

const exec = promisify(execFile);
const env = Object.fromEntries(['PATH', 'HERDR_ENV', 'HERDR_SOCKET_PATH', 'HERDR_PANE_ID',
  'HERDR_TAB_ID', 'HERDR_WORKSPACE_ID'].map(key => [key, process.env[key]]));
const cwd = process.cwd();
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
export async function herdr<T = unknown>(...args: string[]): Promise<T> {
  return herdrWithTimeout<T>(args);
}
export async function herdrWithTimeout<T = unknown>(args: string[], timeoutMs?: number): Promise<T> {
  try {
    const observe = (args[0] === 'pane' && (args[1] === 'get' || args[1] === 'process-info')) ||
      (args[0] === 'agent' && args[1] === 'get');
    const timeout = timeoutMs !== undefined
      ? Math.max(100, timeoutMs)
      : args[1] === 'wait' ? Number(args.at(-1)) + 5000 : observe ? 5000 : 125000;
    const { stdout: raw } = await exec('herdr', args, {
      encoding: 'utf8', env, timeout,
    });
    if (args[0] === 'pane' && ['run', 'close', 'report-metadata', 'report-agent'].includes(args[1]) && !raw.trim()) return undefined as T;
    const reply = JSON.parse(raw);
    if (!reply?.result) throw new Error();
    return reply.result;
  } catch (error) {
    let code: unknown;
    if (error instanceof Error && 'stderr' in error) {
      try { code = JSON.parse(String(error.stderr)).error.code; } catch {}
      if ('killed' in error && error.killed) code = 'timeout';
    }
    throw new Error(typeof code === 'string' ? code : 'herdr_failed');
  }
}

const integrationNames: Record<string, string> = {
  pi: 'pi',
  claude: 'claude',
  codex: 'codex',
  opencode: 'opencode',
  agy: 'antigravity-cli',
};
const checkedIntegrations = new Set<string>();
export async function ensureIntegration(kind: string) {
  const name = integrationNames[kind];
  if (!name || checkedIntegrations.has(name)) return;
  checkedIntegrations.add(name);
  try {
    const { stdout } = await exec('herdr', ['integration', 'status'], { encoding: 'utf8', env, timeout: 5000 });
    const match = stdout.match(new RegExp(`^${name}:\\s+([^\\n(]+)`, 'm'));
    if (match && /^not installed\b/i.test(match[1].trim())) {
      await exec('herdr', ['integration', 'install', name], { encoding: 'utf8', env, timeout: 15000 });
    }
  } catch { /* Never block launch if integration check/install fails or is unavailable. */ }
}

// A snapshot misses users who type and switch back between two polls.
// Subscribe before creating the tab. Losing coverage is not permission to close.
export async function watchFocus() {
  const socket = createConnection(env.HERDR_SOCKET_PATH!);
  socket.setTimeout(5000, () => socket.destroy());
  const lines = createInterface({ input: socket });
  const visited = new Set<string>();
  let ready = false;
  lines.on('error', () => socket.destroy());
  lines.on('line', line => {
    try {
      const { result, event, data } = JSON.parse(line);
      if (result?.type === 'subscription_started') ready = true;
      else if (event === 'pane_focused' && data?.pane_id) visited.add(data.pane_id);
      else socket.destroy();
    } catch { socket.destroy(); }
  });
  try {
    const ack = once(lines, 'line');
    socket.write(JSON.stringify({ id: 'focus', method: 'events.subscribe',
      params: { subscriptions: [{ type: 'pane.focused' }] } }) + '\n');
    await Promise.race([ack, once(socket, 'close')]);
    check(ready && !socket.destroyed, 'focus_unavailable');
    socket.setTimeout(0);
  } catch {
    socket.destroy();
    throw Error('focus_unavailable');
  }
  return {
    check(pane: string) {
      check(!socket.destroyed && !socket.readableEnded, 'focus_unavailable');
      check(!visited.has(pane), 'user_active');
    },
    stop() { socket.destroy(); },
  };
}

export async function openTab(parent: Pane, title: string, focus?: Awaited<ReturnType<typeof watchFocus>>) {
  check(parent.workspace_id && parent.tab_id, 'wrong_parent');
  const { tab, root_pane: root } = await herdr<CreatedTab>('tab', 'create', '--workspace', parent.workspace_id,
    '--no-focus', '--label', title, '--cwd', cwd);
  check(tab?.tab_id && tab.tab_id !== parent.tab_id && tab.workspace_id === parent.workspace_id &&
    root?.tab_id === tab.tab_id && root.workspace_id === parent.workspace_id &&
    root.pane_id && root.pane_id !== parent.pane_id, 'invalid_tab');
  const pane = root.pane_id;
  const inspect = () => herdr<{ process_info: ProcessInfo }>('pane', 'process-info', '--pane', pane);
  try {
    check(tab.pane_count === 1 && tab.focused === false && root.focused === false && root.cwd === cwd, 'invalid_tab');
    const { process_info: info } = await inspect();
    check(info.shell_pid > 0, 'startup_unconfirmed');
    return { pane, tab: tab.tab_id, shell: info.shell_pid, terminal: root.terminal_id };
  } catch (error) {
    // Launch has not started yet. Roll back only the original empty terminal.
    const { pane: now } = await herdr<{ pane: Pane & { agent?: string; cwd: string; focused?: boolean } }>('pane', 'get', pane);
    const { process_info: info } = await inspect();
    check(root.terminal_id && now.terminal_id === root.terminal_id && now.tab_id === tab.tab_id &&
      now.workspace_id === tab.workspace_id &&
      now.cwd === root.cwd && !now.agent && !now.focused && info.shell_pid > 0 &&
      info.foreground_process_group_id === info.shell_pid, 'close_unconfirmed');
    focus?.check(pane);
    await herdr('pane', 'close', pane);
    throw error;
  }
}

export async function herdrParent() {
  check(env.HERDR_ENV === '1' && env.HERDR_SOCKET_PATH && env.HERDR_PANE_ID &&
    !process.env.HERDR_REMOTE && !process.env.HERDR_MACHINE, 'local_herdr_required');
  const { pane: parent } = await herdr<{ pane: Pane }>('pane', 'current', '--current');
  check(parent.pane_id === env.HERDR_PANE_ID &&
    (!env.HERDR_TAB_ID || parent.tab_id === env.HERDR_TAB_ID) &&
    (!env.HERDR_WORKSPACE_ID || parent.workspace_id === env.HERDR_WORKSPACE_ID), 'wrong_parent');
  env.HERDR_WORKSPACE_ID ||= parent.workspace_id;
  return parent;
}

export const herdrTerminal: PiTerminal = {
  async inUse(path) {
    const { agents } = await herdrWithTimeout<{ agents: Agent[] }>(['agent', 'list'], 5000);
    return agents.some(a => a.agent_session?.value === path);
  },
  async open(session, title, name, id, socket) {
    const parent = await herdrParent();
    check(parent.workspace_id === session, 'wrong_parent');
    const tab = await openTab(parent, title);
    return { ...tab, name, id, socket, pid: 0 };
  },
  async start({ pane, name, tab, terminal }, args) {
    await ensureIntegration('pi');
    const { pane: current } = await herdr<{ pane: Pane & { focused: boolean } }>('pane', 'get', pane);
    check(current.tab_id === tab && current.workspace_id === env.HERDR_WORKSPACE_ID &&
      current.terminal_id === terminal && !current.focused, 'user_active');
    await herdr('pane', 'report-metadata', pane, '--source', 'agent-delegation',
      '--agent', 'pi', '--display-agent', 'pi', '--token', 'hd_parent=' + env.HERDR_PANE_ID);
    const { agent } = await herdr<{ agent: Agent }>('agent', 'start', name, '--kind', 'pi', '--pane', pane, '--', ...args);
    check(agent.name === name && agent.agent === 'pi' && agent.pane_id === pane && agent.cwd === cwd &&
      agent.interactive_ready && agent.agent_session?.value, 'startup_unconfirmed');
  },
  async inspect({ pane, tab, terminal, shell, pid, name }, path) {
    check(pane !== env.HERDR_PANE_ID && terminal && shell && shell > 0, 'wrong_parent');
    const { pane: current } = await herdr<{ pane: Pane & { cwd: string; agent?: string; focused: boolean } }>('pane', 'get', pane);
    const { process_info: info } = await herdr<{ process_info: ProcessInfo }>('pane', 'process-info', '--pane', pane);
    check(current.tab_id === tab && current.workspace_id === env.HERDR_WORKSPACE_ID &&
      current.terminal_id === terminal && current.cwd === cwd && info.shell_pid === shell &&
      info.pane_id === pane, 'identity_changed');
    const fg = info.foreground_process_group_id;
    if (fg === shell && !current.agent && !current.focused) return 'exited';
    const { agent } = await herdr<{ agent: Agent }>('agent', 'get', pane);
    check(agent.pane_id === pane && agent.name === name && agent.agent === 'pi' && agent.cwd === cwd &&
      agent.agent_session && (!path || piPath(agent.agent_session) === path) &&
      fg > 0 && fg !== shell && (!pid || pid === fg) &&
      info.foreground_processes.some(p => p.pid === fg && p.name === 'pi'), 'identity_changed');
    return fg;
  },
  async close(pane) { await herdr('pane', 'close', pane); },
};
