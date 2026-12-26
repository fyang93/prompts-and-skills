import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { digest, lockGrant, sessionGrants, sessionMarker, type RootSession } from './state.mts';
import { nativeTargets, sessionBinding, type RequestPane } from './parent.mts';

type Resources = Record<string, { models?: string[]; error?: string }>;
type Config = { harnesses?: Resources };
// How long a caller blocks before getting `submitted`; never a limit on the work.
export const foregroundMs = (wake: boolean) => wake ? 120_000 : 360_000;
const filename = 'agent-delegation.json';
const home = homedir();
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const name = /^[a-z][a-z0-9_-]{0,63}$/;
const model = /^[\w][\w./:@+-]{0,255}$/;

function read(path: string, global: boolean): Config {
  const invalid = () => { throw new Error(global ? 'invalid_global_config' : 'invalid_project_config'); };
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return {};
  if (!existsSync(path)) return invalid();
  let data;
  try { data = JSON.parse(readFileSync(path, 'utf8')); } catch { return invalid(); }
  if (!object(data) || Object.keys(data).some(k => k !== 'harnesses')) return invalid();
  const { harnesses } = data;
  if (harnesses !== undefined) {
    if (!object(harnesses)) return invalid();
    for (const [kind, entry] of Object.entries(harnesses)) {
      if (!name.test(kind) || !object(entry) || Object.keys(entry).some(k => k !== 'models')) return invalid();
      const { models } = entry;
      if (models !== undefined && (!Array.isArray(models) || !models.length ||
        new Set(models).size !== models.length || models.some(id => typeof id !== 'string' || !model.test(id) ||
          (['pi', 'opencode'].includes(kind) && !/^[^/]+\/.+/.test(id))))) invalid();
    }
  }
  return data as Config;
}

// Let Pi enforce its own saved decision. If Pi would ask at startup, use
// the same non-interactive fallback as print mode, never an implicit approval.
export function piNeedsTrustFallback() {
  const dir = process.env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent');
  const load = (name: string) => {
    try { return JSON.parse(readFileSync(join(dir, name), 'utf8')); }
    catch { return undefined; }
  };
  const saved = load('trust.json');
  for (let path = process.cwd(); ; path = dirname(path)) {
    if (typeof saved?.[path] === 'boolean') return false;
    if (path === dirname(path)) break;
  }
  const fallback = load('settings.json')?.defaultProjectTrust;
  return fallback !== 'always' && fallback !== 'never';
}

function projectRoot() {
  const cwd = process.cwd();
  for (let dir = cwd; dir !== home && dir !== dirname(dir); dir = dirname(dir)) {
    const git = join(dir, '.git');
    if (existsSync(join(git, 'HEAD')) || lstatSync(git, { throwIfNoEntry: false })?.isFile()) return dir;
  }
  return cwd;
}

export function configuration() {
  const root = projectRoot();
  const globalDir = join(home, '.agents');
  const projectDir = join(root, '.agents');
  const global = join(globalDir, filename);
  const project = join(projectDir, filename);
  const base = read(global, true).harnesses ?? {};
  const selected = globalDir === projectDir ? {} : (read(project, false).harnesses ?? {});
  // Project overrides global; omitted harnesses and model lists fall back to global.
  const harnesses: Resources = Object.assign(Object.create(null), base);
  for (const [kind, entry] of Object.entries(selected)) {
    const inherited = Object.hasOwn(base, kind) ? base[kind].models : undefined;
    const models = entry.models ?? inherited;
    harnesses[kind] = models ? { models } : {};
  }
  return { global, project, harnesses };
}

// Resolve Pi's catalogue once per launch (including a whole batch), never across commands.
// Pi also accepts fuzzy patterns. Only exact provider/id pairs can authorize a billable turn.
export async function activeConfiguration(requested?: string) {
  const config = configuration();
  const allowed = config.harnesses.pi?.models;
  if (!allowed && requested === undefined) return config;

  const result = await promisify(execFile)('pi', ['--no-extensions', '--list-models'],
    { encoding: 'utf8', timeout: 15000, env: { ...process.env, NO_COLOR: '1' } }).catch(() => undefined);
  if (!result) {
    // Keep help and settings for other harnesses usable without advertising unverified models.
    if (!allowed) throw Error('pi_model_list_unavailable');
    config.harnesses.pi = { models: [], error: 'pi_model_list_unavailable' };
    return config;
  }
  const available = new Set<string>();
  for (const row of result.stdout.split('\n')) {
    const [provider, id, context] = row.trim().split(/\s+/);
    if (id && /^\d/.test(context)) available.add(provider + '/' + id);
  }
  if (requested !== undefined && !available.has(requested)) throw Error('exact_pi_model_required');
  if (allowed) config.harnesses.pi.models = allowed.filter(id => available.has(id));
  return config;
}

export type Grant = { pane: string; owner: string; root: RootSession | null; cross?: boolean; issue?: boolean; gen?: number };
export type Dispatch = { kind: string; task: string; model?: string; grant: Grant };

function authority(parent: RequestPane) {
  const { agent, id } = sessionBinding(parent);
  const value = parent.agent_session!.value;
  let binding = sessionMarker('delegated', id).binding();
  if (binding === undefined && id !== value) binding = sessionMarker('delegated', value).binding();
  const delegated = binding !== undefined || Object.hasOwn(parent.tokens ?? {}, 'hd_parent');
  return { caller: agent, delegated, root: delegated ? binding ?? null : { agent, id } };
}

function grantKey({ agent, id }: RootSession, kind: string) {
  return digest(JSON.stringify([agent, id, kind]));
}

function checkTarget(kind: string) {
  if (kind !== 'pi' && !nativeTargets.has(kind)) throw Error('interactive_adapter_required');
}

function readGrant(key: string, kind: string, harnesses: Resources) {
  const saved = sessionGrants.read(key);
  const gen = typeof saved?.gen === 'number' && Number.isSafeInteger(saved.gen) ? saved.gen : 0;
  const configured = gen === 0 && Object.hasOwn(harnesses, kind);
  return { active: configured || (!!saved && typeof saved === 'object' && saved.active !== false), gen };
}

export async function setSessionGrant(kind: string, parent: RequestPane, active: boolean, expectedGen?: number) {
  checkTarget(kind);
  const { delegated, root } = authority(parent);
  if (delegated || !root) throw Error('root_session_required');
  const key = grantKey(root, kind);
  // A broken config must not prevent revocation; it only affects the status reported.
  let harnesses: Resources = {};
  if (!active) {
    try { harnesses = configuration().harnesses; } catch { /* Ignore unavailable pre-authorization. */ }
  }
  const release = await lockGrant(key);
  try {
    const current = readGrant(key, kind, harnesses);
    if (expectedGen !== undefined && current.gen !== expectedGen) throw Error('authorization_changed');
    sessionGrants.write(key, { active, gen: active ? current.gen : current.gen + 1 });
    return { status: active ? 'granted' : current.active ? 'revoked' : 'none', kind };
  } finally { await release(); }
}

export function authorize(kind: string, requested: string | undefined, parent: RequestPane,
  explicitTask?: string, harnesses = configuration().harnesses): { model?: string; grant: Grant } {
  checkTarget(kind);
  const { caller, delegated, root } = authority(parent);
  const cross = caller !== kind;
  if (!cross && explicitTask !== undefined) throw Error('invalid_user_request');

  const { source, value, kind: type } = parent.agent_session!;
  const owner = digest(JSON.stringify([caller, source, type, value]));
  const grant: Grant = { pane: parent.pane_id, owner, root };
  if (cross) grant.cross = true;
  // A Claude child of Pi cannot keep launching Claude after the root revokes it.
  if (cross || (root && root.agent !== kind)) {
    if (!root) throw Error('delegation_root_unknown');
    const saved = readGrant(grantKey(root, kind), kind, harnesses);
    grant.gen = saved.gen;
    if (!saved.active) {
      if (delegated) throw Error(saved.gen ? 'root_grant_revoked' : 'root_grant_required');
      if (!explicitTask?.trim()) throw Error('user_request_required');
      grant.issue = true;
    }
  }

  const { models: allowed, error } = harnesses[kind] ?? {};
  if (error) throw Error(error);
  if (allowed?.length === 0) throw Error('no_available_pi_models');
  if (requested !== undefined && (!model.test(requested) || (allowed && !allowed.includes(requested)))) {
    throw Error('model_not_allowed');
  }
  const selected = requested ?? allowed?.[0];
  return { model: selected, grant };
}

export function sameGrant(a: Grant, b: Grant) {
  return a.pane === b.pane && a.owner === b.owner && a.cross === b.cross && a.gen === b.gen &&
    a.root?.agent === b.root?.agent && a.root?.id === b.root?.id;
}

// Re-read the caller before submission, then persist session-scoped cross-harness authorization.
export async function confirmGrant(job: Dispatch, herdr: <T>(...args: string[]) => Promise<T>, submit = false) {
  const { grant, kind, model: selected, task } = job;
  let pane: RequestPane;
  try {
    ({ pane } = await herdr<{ pane: RequestPane }>('pane', 'get', grant.pane));
    const next = authorize(kind, selected, pane, grant.issue ? task : undefined);
    if (next.model !== selected || !sameGrant(next.grant, grant)) throw Error();
    if (next.grant.issue && submit) {
      await setSessionGrant(kind, pane, true, next.grant.gen);
    }
  } catch { throw Error('authorization_changed'); }
}

export function resourceHelp(resources: Resources, parent?: RequestPane, tern = false) {
  const lines = [tern
    ? 'Tern shortcut: Pi → Pi. Other workflows: references/tern.md or tern COMMAND --help.'
    : 'Herdr: defaults to caller’s harness. Only beyond this shortcut: herdr --skill.'];
  if (!tern) lines.push('One-shot Claude: no background Bash or subagents; shell commands stop at timeout. --keep leaves Claude settings unchanged.');
  const context = !tern && parent?.agent_session ? authority(parent) : undefined;
  if (!tern && !context?.delegated) lines.push(
    'Configured harnesses are pre-authorized. For a different harness explicitly requested by the user, register once for this session and its descendants:',
    '  grant --kind NAME  (before delegating; starts no model), or on first direct use:',
    '  run --user-requested --kind <' + ['pi', ...nativeTargets].filter(kind => kind !== context?.caller).join('|') + '> --task TEXT',
    'Reuse without --user-requested. Revoke for the whole session: revoke --kind NAME.');
  else if (!tern) lines.push('Use existing root grants without extra flags. Report missing grants to the parent, not the user.');
  const configured = Object.entries(resources).filter(([kind, { models }]) => models && (!tern || kind === 'pi'));
  for (const [kind, { models, error }] of configured) {
    if (error) lines.push(kind + ': ' + error);
    else lines.push(models?.length
      ? kind + ' allowed models (first is default; select with --model ID): ' + models.join(', ')
      : kind + ': no available models in the allowlist. Check login or references/configure.md.');
  }
  if (!configured.length) {
    lines.push('No model allowlist configured; callers may pass --model ID or omit for default (remind user: references/configure.md).');
  }
  return '\n' + lines.join('\n');
}
