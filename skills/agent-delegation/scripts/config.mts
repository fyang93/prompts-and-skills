import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { digest, sessionGrants, sessionMarker } from './state.mts';
import { grantEvent, nativeTargets, parentKind, parentRequest, sessionBinding, verifyGrantHistory, type Request, type RequestPane } from './parent.mts';

type Resources = Record<string, { models?: string[] }>;
export const nativeSeconds = 360;
type Config = { harnesses?: Resources; trustedProjects?: Record<string, string> };
const filename = 'agent-delegation.json';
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
  const globalDir = join(home, '.agents');
  const projectDir = join(root, '.agents');
  const global = join(globalDir, filename);
  const project = join(projectDir, filename);
  const { data } = read(global, true);
  const base = data.harnesses ?? {};
  const local = globalDir === projectDir ? undefined : read(project, false);
  const selected = local?.data.harnesses ?? {};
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

export type Grant = { pane: string; owner: string; turn?: string; issue?: string };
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

function targetSuffixes(request: Request, kind: string) {
  // Check literal target identifiers only. The parent judges the request, not this parser.
  const tokens = [...request[1].matchAll(/[\w@+-]+(?:[./:][\w@+-]+)*/g)];
  const suffixes = tokens.flatMap(({ 0: token, input, index }) => {
    const ids = token.toLowerCase().split(/[^\w-]+/);
    if (!ids.includes(kind) || !ids.every(id => id === 'pi' || nativeTargets.has(id))) return [];
    return [ids.at(-1) === kind ? input.slice(index + token.length) : ''];
  });
  return { tokens, suffixes };
}

// A saved grant persists for the session until revoked. Verify the authorizing
// turn and check for revocation across the tail window and full transcript.
function evidence(parent: RequestPane, kind: string, explicit: boolean) {
  const denied = explicit ? 'user_request_unconfirmed' : 'user_request_required';
  if (!canAttest(parent)) throw Error(denied);
  const key = grantKey(parent, kind);
  const saved = sessionGrants.read(key);
  if (!saved && !explicit) throw Error(denied);
  const history: Request[] = [];
  const revocations: string[] = [];
  const request = parentRequest(parent, saved ? history : undefined, revocations);
  const revoked = (text: string) => text.trim() === 'hd revoke --kind ' + kind;
  if (revoked(request[1]) || revocations.some(revoked)) {
    if (saved) sessionGrants.remove(key);
    throw Error(denied);
  }
  if (explicit && targetSuffixes(request, kind).suffixes.length) {
    return { request, source: digest(JSON.stringify(request)), saved: undefined };
  }
  if (!saved) throw Error(denied);
  // The newest decision on this branch wins. Only scan the full transcript
  // when neither revocation nor the saved source was visible in the tail.
  let status = grantEvent(request, saved.source, kind);
  for (const entry of history) {
    if (status) break;
    status = grantEvent(entry, saved.source, kind);
  }
  status ??= verifyGrantHistory(parent, saved.source, kind);
  if (status === 'revoked') {
    sessionGrants.remove(key);
    throw Error(denied);
  }
  if (status !== 'valid') throw Error(denied);
  return { request, source: saved.source, saved };
}

// The initiating model attests to intent; explicit calls always require fresh evidence.
function checkRequest(request: Request, kind: string, selected: string | undefined, reuse: boolean) {
  const { suffixes } = targetSuffixes(request, kind);
  if (!reuse && !suffixes.length) throw Error('user_request_unconfirmed');
  const flags = suffixes.flatMap(s => /^[ \t]+--model[ \t]+([\w./:@+-]+)/.exec(s)?.slice(1) ?? []);
  if (flags.length && !selected) throw Error('model_required');
  if (flags.some(id => id !== selected && id !== selected + '.')) throw Error('model_not_allowed');
}

export function authorize(kind: string, requested: string | undefined, parent: RequestPane,
  explicitTask?: string): { model?: string; grant: Grant } {
  if (kind !== 'pi' && !nativeTargets.has(kind)) throw Error('interactive_adapter_required');
  const caller = parentKind(parent);
  const input = caller === kind ? undefined : evidence(parent, kind, !!explicitTask?.trim());
  if (caller === kind && explicitTask !== undefined) throw Error('invalid_user_request');

  const { harnesses, pending } = configuration();
  if (pending) throw Error('project_approval_required');
  const allowed = harnesses[kind]?.models;
  if (allowed && !allowed.length) throw Error('model_not_allowed');
  if (requested !== undefined && (!model.test(requested) || (allowed && !allowed.includes(requested)))) {
    throw Error('model_not_allowed');
  }
  if (allowed && !requested && allowed.length > 1) throw Error('model_required');
  const selected = requested ?? allowed?.[0];
  const { source, value, kind: type } = parent.agent_session!;
  const owner = digest(JSON.stringify([caller, source, type, value]));
  const grant: Grant = { pane: parent.pane_id, owner };
  if (input) {
    const { request, source, saved } = input;
    checkRequest(request, kind, selected, !!saved);
    if (!saved) grant.issue = source;
    grant.turn = digest(JSON.stringify([owner, request, source, kind, selected, saved ? undefined : explicitTask]));
  }
  return { model: selected, grant };
}

// Same policy for both delivery paths, including follow-ups. Re-read the caller
// before submission, then persist session-scoped cross-harness authorization.
export async function confirmGrant(job: Dispatch, herdr: <T>(...args: string[]) => Promise<T>, submit = false) {
  const { grant, kind, model: selected, task } = job;
  let pane: RequestPane;
  try {
    ({ pane } = await herdr<{ pane: RequestPane }>('pane', 'get', grant.pane));
    const next = authorize(kind, selected, pane, grant.issue ? task : undefined);
    if (next.model !== selected || next.grant.pane !== grant.pane ||
        next.grant.owner !== grant.owner || next.grant.turn !== grant.turn || next.grant.issue !== grant.issue) throw Error();
  } catch { throw Error('authorization_changed'); }
  if (grant.issue && submit) sessionGrants.write(grantKey(pane, kind), { source: grant.issue, model: selected });
}

export function resourceHelp(resources: Resources, parent?: RequestPane, tern = false) {
  const lines = [tern
    ? 'Tern shortcut: Pi → Pi. Other workflows: references/tern.md or tern COMMAND --help.'
    : 'Herdr: defaults to caller’s harness. Only beyond this shortcut: herdr --skill.'];
  if (!tern && (!parent || canAttest(parent))) lines.push(
    'For a different harness explicitly requested by the user (valid for this session until revoked):',
    '  run --user-requested --kind <pi|' + [...nativeTargets].join('|') + '> --task TEXT',
    'Reuse the same target without --user-requested. User revocation: hd revoke --kind NAME.');
  const configured = Object.entries(resources).filter(([kind, { models }]) => models && (!tern || kind === 'pi'));
  for (const [kind, { models }] of configured) {
    lines.push(models!.length ? kind + ' allowed models (select with --model ID): ' + models!.join(', ')
      : kind + ' blocked: conflicting model allowlists (see config).');
  }
  if (!configured.length) {
    lines.push('No model allowlist configured; callers may pass --model ID or omit for default (remind user: references/configure.md).');
  }
  return '\n' + lines.join('\n');
}
