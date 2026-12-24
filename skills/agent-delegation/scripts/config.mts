import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { digest, sessionGrants, sessionMarker } from './state.mts';
import { nativeTargets, parentKind, sessionBinding, type RequestPane } from './parent.mts';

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

export type Grant = { pane: string; owner: string; cross?: boolean; issue?: boolean; gen?: number };
export type Dispatch = { kind: string; task: string; model?: string; grant: Grant };

function canAttest(parent: RequestPane) {
  const ref = parent.agent_session;
  if (!ref || Object.hasOwn(parent.tokens ?? {}, 'hd_parent')) return false;
  const { id } = sessionBinding(parent);
  return !sessionMarker('delegated', id).exists() &&
    (id === ref.value || !sessionMarker('delegated', ref.value).exists());
}

function grantKey(parent: RequestPane, kind: string) {
  const { agent, id } = sessionBinding(parent);
  return digest(JSON.stringify([agent, id, kind]));
}

function readGrant(key: string): { active: boolean; gen: number } {
  const saved = sessionGrants.read(key);
  if (!saved || typeof saved !== 'object') return { active: false, gen: 0 };
  const gen = typeof saved.gen === 'number' && Number.isSafeInteger(saved.gen) ? saved.gen : 0;
  return { active: saved.active !== false, gen };
}

export function revokeGrant(kind: string, parent: RequestPane) {
  if (kind !== 'pi' && !nativeTargets.has(kind)) throw Error('interactive_adapter_required');
  const key = grantKey(parent, kind);
  const current = readGrant(key);
  sessionGrants.write(key, { active: false, gen: current.gen + 1 });
  return { status: current.active ? 'revoked' : 'none', kind };
}

export function authorize(kind: string, requested: string | undefined, parent: RequestPane,
  explicitTask?: string, harnesses = configuration().harnesses): { model?: string; grant: Grant } {
  if (kind !== 'pi' && !nativeTargets.has(kind)) throw Error('interactive_adapter_required');
  const caller = parentKind(parent);
  const cross = caller !== kind;
  if (!cross && explicitTask !== undefined) throw Error('invalid_user_request');

  const configured = Object.hasOwn(harnesses, kind);

  let issue = false;
  let gen: number | undefined;
  if (cross) {
    const explicit = !!explicitTask?.trim();
    const denied = explicit ? 'user_request_unconfirmed' : 'user_request_required';
    if (!canAttest(parent)) throw Error(denied);
    const saved = readGrant(grantKey(parent, kind));
    gen = saved.gen;
    const preauthorized = configured && saved.gen === 0;
    if (!saved.active && !preauthorized) {
      if (!explicit) throw Error(denied);
      issue = true;
    }
  }

  const { models: allowed, error } = harnesses[kind] ?? {};
  if (error) throw Error(error);
  if (allowed?.length === 0) throw Error('no_available_pi_models');
  if (requested !== undefined && (!model.test(requested) || (allowed && !allowed.includes(requested)))) {
    throw Error('model_not_allowed');
  }
  const selected = requested ?? allowed?.[0];
  const { source, value, kind: type } = parent.agent_session!;
  const owner = digest(JSON.stringify([caller, source, type, value]));
  const grant: Grant = { pane: parent.pane_id, owner };
  if (cross) {
    grant.cross = true;
    grant.gen = gen;
    if (issue) grant.issue = true;
  }
  return { model: selected, grant };
}

// Re-read the caller before submission, then persist session-scoped cross-harness authorization.
export async function confirmGrant(job: Dispatch, herdr: <T>(...args: string[]) => Promise<T>, submit = false) {
  const { grant, kind, model: selected, task } = job;
  let pane: RequestPane;
  try {
    ({ pane } = await herdr<{ pane: RequestPane }>('pane', 'get', grant.pane));
    const next = authorize(kind, selected, pane, grant.issue ? task : undefined);
    if (next.model !== selected || next.grant.pane !== grant.pane ||
        next.grant.owner !== grant.owner || !!next.grant.cross !== !!grant.cross ||
        (grant.issue && next.grant.gen !== grant.gen)) throw Error();
  } catch { throw Error('authorization_changed'); }
  if (grant.issue && submit) sessionGrants.write(grantKey(pane, kind), { active: true, gen: grant.gen ?? 0 });
}

export function resourceHelp(resources: Resources, parent?: RequestPane, tern = false) {
  const lines = [tern
    ? 'Tern shortcut: Pi → Pi. Other workflows: references/tern.md or tern COMMAND --help.'
    : 'Herdr: defaults to caller’s harness. Only beyond this shortcut: herdr --skill.'];
  if (!tern) lines.push('One-shot Claude: no background Bash or subagents; shell commands stop at timeout. --keep leaves Claude settings unchanged.');
  if (!tern && (!parent || canAttest(parent))) lines.push(
    'Configured harnesses in agent-delegation.json are pre-authorized for cross-harness dispatch in non-delegated sessions.',
    'For an unconfigured harness explicitly requested by the user (valid for this session until revoked):',
    '  run --user-requested --kind <pi|' + [...nativeTargets].join('|') + '> --task TEXT',
    'Reuse the same target without --user-requested. Revoke for this session: revoke --kind NAME.');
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
