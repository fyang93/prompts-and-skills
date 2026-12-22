import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { digest, sessionMarker } from './state.mts';
import { nativeTargets, parentKind, parentRequest, sessionBinding, type RequestPane } from './parent.mts';

type Resources = Record<string, { models?: string[] }>;
export const nativeSeconds = 360;
type Config = { harnesses?: Resources; trustedProjects?: Record<string, string> };
const filename = 'herdr-delegation.json';
const home = homedir();
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const name = /^[a-z][a-z0-9_-]{0,63}$/;
const model = /^[\w][\w./:@+-]{0,255}$/;

function read(path: string, global: boolean): { data: Config; hash: string } {
  const invalid = () => { throw new Error(global ? 'invalid_global_config' : 'invalid_project_config'); };
  // lstat on the file alone would follow a linked .agents directory into a repository.
  const dir = lstatSync(dirname(path), { throwIfNoEntry: false });
  if (dir && !dir.isDirectory()) invalid();
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return { data: {}, hash: '' };
  if (!stat.isFile() || stat.size > 65536) invalid();
  const bytes = readFileSync(path);
  let data;
  try { data = JSON.parse(bytes.toString()); } catch { return invalid(); }
  if (!object(data) || Object.keys(data).some(k => k !== 'harnesses' && !(global && k === 'trustedProjects'))) return invalid();
  const { harnesses, trustedProjects } = data;
  if (trustedProjects !== undefined && (!object(trustedProjects) ||
    Object.values(trustedProjects).some(v => typeof v !== 'string' || !/^[a-f0-9]{64}$/.test(v)))) invalid();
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
  return { data: data as Config, hash: createHash('sha256').update(bytes).digest('hex') };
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
  const global = join(home, '.agents', filename);
  const project = join(root, '.agents', filename);
  const { data } = read(global, true);
  const base = data.harnesses ?? {};
  const local = global === project ? undefined : read(project, false);
  const selected = local?.data.harnesses ?? base;
  // Omitting a harness cannot erase an inherited model restriction.
  const harnesses: Resources = Object.assign(Object.create(null), base);
  let expands = false;
  for (const [kind, entry] of Object.entries(selected)) {
    const inherited = Object.hasOwn(base, kind) ? base[kind].models : undefined;
    if (entry.models?.some(id => !inherited?.includes(id))) expands = true;
    // Omission inherits the allowlist; it never re-enables a disallowed CLI default.
    const models = entry.models ?? inherited;
    harnesses[kind] = models ? { models } : {};
  }
  const pending = expands && local && data.trustedProjects?.[root] !== local.hash
    ? { root, sha256: local.hash } : undefined;
  return { global, project, harnesses, pending };
}

export type Grant = { pane: string; owner: string; turn?: string };
export type Dispatch = { kind: string; task: string; model?: string; grant: Grant };

function canAttest(parent: RequestPane) {
  const ref = parent.agent_session;
  if (!ref || Object.hasOwn(parent.tokens ?? {}, 'hd_parent')) return false;
  const { id } = sessionBinding(parent);
  return !sessionMarker('delegated', id).exists() &&
    (id === ref.value || !sessionMarker('delegated', ref.value).exists());
}

// The initiating model attests to intent; the adapter supplies only the current native input.
function userGrant(parent: RequestPane, kind: string, selected: string | undefined, task: string, configured: boolean) {
  if (!canAttest(parent)) throw Error('user_request_unconfirmed');
  const request = parentRequest(parent);
  if (request[1].trim() === 'hd revoke --kind ' + kind) throw Error('user_request_unconfirmed');
  // Check literal target identifiers only. The parent judges the request, not this parser.
  const tokens = [...request[1].matchAll(/[\w@+-]+(?:[./:][\w@+-]+)*/g)];
  const suffixes = tokens.flatMap(({ 0: token, input, index }) => {
    const ids = token.toLowerCase().split(/[^\w-]+/);
    if (!ids.includes(kind) || !ids.every(id => id === 'pi' || nativeTargets.has(id))) return [];
    return [ids.at(-1) === kind ? input.slice(index + token.length) : ''];
  });
  if (!suffixes.length) throw Error('user_request_unconfirmed');
  const flags = suffixes.flatMap(s => /^[ \t]+--model[ \t]+([\w./:@+-]+)/.exec(s)?.slice(1) ?? []);
  if (flags.length && !selected) throw Error('model_required');
  if (flags.some(id => id !== selected && id !== selected + '.')) throw Error('model_not_allowed');
  if (selected && !configured && !flags.length) {
    // Verify the exact ID, not a particular word order. Provider/model
    // syntax is native to Pi and OpenCode. Other clients need --model
    // for path-like IDs; plain words also require that explicit syntax.
    const supplied = tokens.some(([id], i) => id === selected && tokens[i - 1]?.[0] !== '--model');
    const qualified = selected.includes('/') && (kind === 'pi' || kind === 'opencode');
    const bare = !selected.includes('/') && /[0-9-]/.test(selected);
    if (!supplied || !(bare || qualified)) throw Error('model_not_allowed');
  }
  return digest(JSON.stringify([sessionBinding(parent).id, request, kind, selected, task]));
}

export function authorize(kind: string, requested: string | undefined, parent: RequestPane,
  explicitTask?: string): { model?: string; grant: Grant } {
  if (kind !== 'pi' && !nativeTargets.has(kind)) throw Error('interactive_adapter_required');
  const caller = parentKind(parent);
  if (caller !== kind && !explicitTask?.trim()) throw Error('user_request_required');
  if (caller === kind && explicitTask !== undefined) throw Error('invalid_user_request');

  const { harnesses, pending } = configuration();
  if (pending) throw Error('project_approval_required');
  const allowed = harnesses[kind]?.models;
  if (requested !== undefined && (!model.test(requested) || (allowed ? !allowed.includes(requested) : caller === kind))) {
    throw Error('model_not_allowed');
  }
  if (allowed && !requested && allowed.length > 1) throw Error('model_required');
  const selected = requested ?? allowed?.[0];
  const { source, value, kind: type } = parent.agent_session!;
  const owner = digest(JSON.stringify([caller, source, type, value]));
  const turn = explicitTask === undefined ? undefined : userGrant(parent, kind, selected, explicitTask, !!allowed);
  return { model: selected, grant: { pane: parent.pane_id, owner, turn } };
}

// Same policy for both delivery paths, including follow-ups. Re-read the caller
// before submission, then consume only cross-harness, task-specific evidence.
export async function confirmGrant(job: Dispatch, herdr: <T>(...args: string[]) => Promise<T>, submit = false) {
  const { grant, kind, model: selected, task } = job;
  try {
    const { pane } = await herdr<{ pane: RequestPane }>('pane', 'get', grant.pane);
    const next = authorize(kind, selected, pane, grant.turn ? task : undefined);
    if (next.model !== selected || next.grant.pane !== grant.pane ||
        next.grant.owner !== grant.owner || next.grant.turn !== grant.turn) throw Error();
  } catch { throw Error('authorization_changed'); }
  if (grant.turn) {
    const marker = sessionMarker('spent', grant.turn);
    if (submit ? !marker.claim() : marker.exists()) throw Error('authorization_spent');
  }
}

export function resourceHelp(resources: Resources, parent?: RequestPane) {
  const lines = [
    'Default: the calling session’s own harness. Model lists do not authorize another harness.',
    'Use native interactive Herdr tabs only. If unavailable, report the blocker; never use a standalone CLI.',
  ];
  if (!parent || canAttest(parent)) lines.push(
    'For a different harness explicitly requested by the user for this task (not mentions, questions, quotes or refusals):',
    '  run --user-requested --kind <pi|' + [...nativeTargets].join('|') + '> --label TITLE --task TEXT',
    'Cross-harness ask also requires --user-requested. No config entry needed.',
    'Respect configured models; otherwise omit --model unless the user named an exact ID.');
  lines.push('Use --async then collect RECEIPT, or allow ' + (nativeSeconds + 30) + 's for a synchronous call.');
  for (const [kind, { models }] of Object.entries(resources)) {
    if (models) lines.push(kind + ' allowed models (select with --model ID): ' + models.join(', '));
  }
  return '\n' + lines.join('\n');
}
