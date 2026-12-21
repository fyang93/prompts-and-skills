import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { digest, parentState } from './state.mts';
import { piPath } from './pi-reply.mts';
import { bounded, records } from './transcripts.mts';

type Resources = Record<string, { models?: string[] }>;
export const nativeTargets = new Set(['claude', 'codex', 'opencode', 'agy']);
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
  const base = data.harnesses ?? { pi: {} };
  const local = global === project ? undefined : read(project, false);
  const selected = local?.data.harnesses ?? base;
  const harnesses: Resources = Object.create(null);
  let expands = false;
  for (const [kind, entry] of Object.entries(selected)) {
    const inherited = Object.hasOwn(base, kind) ? base[kind].models : undefined;
    if (!Object.hasOwn(base, kind) || entry.models?.some(id => !inherited?.includes(id))) expands = true;
    // Omission inherits the allowlist; it never re-enables a disallowed CLI default.
    const models = entry.models ?? inherited;
    harnesses[kind] = models ? { models } : {};
  }
  const pending = expands && local && data.trustedProjects?.[root] !== local.hash
    ? { root, sha256: local.hash } : undefined;
  const implicit = !data.harnesses && !local?.data.harnesses;
  return { global, project, harnesses, pending, implicit };
}

export type RequestPane = {
  pane_id: string; tokens?: Record<string, string>;
  agent_session?: { agent: string; kind: string; source: string; value: string };
};
export type Grant = { pane: string; turn: string; origin?: string };

function permits(parent: RequestPane) {
  return parentState(parent.pane_id, parent.agent_session?.value);
}

// --user-requested is the Pi parent's attestation of intent, not a language
// classifier. Verify provenance and identifiers; never infer a standing grant.
function userGrant(parent: RequestPane, kind: string, requested: string | undefined, scope: 'once' | 'session', origin?: string): Grant {
  const session = parent.agent_session;
  if (parent.tokens?.hd_parent || session?.agent !== 'pi') throw Error('user_request_unconfirmed');
  const path = piPath(session);
  const entries = records(bounded(path, 'recent-lines'));
  let next = entries.at(-1)?.id;
  const messages: [string, string][] = [];
  for (const { id, parentId, type, message } of entries.reverse()) {
    if (!id || id !== next || type === 'session') break;
    next = parentId;
    if (type !== 'message') {
      if (!origin && type === 'compaction') break;
      continue;
    }
    const { role, stopReason, content } = message;
    if (!origin && role === 'assistant' && stopReason !== 'toolUse') break;
    if (role !== 'user') continue;
    const text = typeof content === 'string' ? content :
      content.filter((part: { type: string }) => part.type === 'text').map((part: { text: string }) => part.text).join('\n');
    if (text.trim() === 'hd revoke --kind ' + kind) break;
    if (origin && id !== origin) continue;
    messages.push([id, text]);
    if (scope === 'session') break;
  }
  if (requested !== undefined && !model.test(requested)) throw Error('model_not_allowed');
  if (scope === 'session') {
    const command = 'hd permit --kind ' + kind + (requested ? ' --model ' + requested : '');
    if (messages[0]?.[1].trim() !== command) throw Error('user_request_unconfirmed');
  } else {
    // Check whole identifiers against the registry, not how the user joined
    // them. Unrelated paths, addresses and compound names aren't evidence.
    const names = messages.flatMap(([, text]) => [...text.matchAll(/[\w@+-]+(?:[./:][\w@+-]+)*/g)])
      .flatMap(({ 0: token, input, index }) => {
        const ids = token.toLowerCase().split(/[^\w-]+/);
        if (!ids.includes(kind) || !ids.every(id => id === 'pi' || nativeTargets.has(id))) return [];
        return [{ last: ids.at(-1), suffix: input.slice(index + token.length) }];
      });
    if (!names.length) throw Error('user_request_unconfirmed');
    if (requested && !names.some(({ last, suffix }) => {
      if (last !== kind) return false;
      const id = /^[ \t]+(?:(--model)[ \t]+)?([\w./:@+-]+)/.exec(suffix);
      if (!id || (!id[1] && !/[0-9-]/.test(requested))) return false;
      return id[2] === requested || id[2] === requested + '.';
    })) throw Error('model_not_allowed');
  }
  return { pane: parent.pane_id, turn: digest(JSON.stringify([path, messages, kind, requested, scope])),
    origin: scope === 'session' ? messages[0][0] : undefined };
}

export function sessionPermission(parent: RequestPane, kind: string, action: 'permit' | 'revoke', requested?: string) {
  if (!nativeTargets.has(kind)) throw Error('invalid_target');
  const state = permits(parent);
  const key = 'permit-' + kind;
  if (action === 'revoke') {
    state.remove(key);
    return { status: 'revoked', kind };
  }
  if (!configuration().implicit) throw Error('configured_harness_list');
  const grant = userGrant(parent, kind, requested, 'session');
  state.write(key, { ...grant, model: requested });
  return { status: 'permitted', kind, model: requested, scope: 'session' };
}

export function authorize(kind: string, requested?: string, parent?: RequestPane, explicit = false): { model?: string; grant?: Grant } {
  const { harnesses, pending, implicit } = configuration();
  if (pending) throw new Error('project_approval_required');
  if (implicit && parent && nativeTargets.has(kind)) {
    if (explicit) return { model: requested, grant: userGrant(parent, kind, requested, 'once') };
    const saved = permits(parent).read('permit-' + kind);
    if (!saved?.origin) throw Error('target_disabled');
    if (requested !== undefined && requested !== saved.model) throw Error('model_not_allowed');
    const grant = userGrant(parent, kind, saved.model, 'session', saved.origin);
    if (grant.turn !== saved.turn || grant.origin !== saved.origin) throw Error('user_request_unconfirmed');
    return { model: saved.model, grant };
  }
  if (!Object.hasOwn(harnesses, kind)) throw new Error('target_disabled');
  const { models } = harnesses[kind];
  if (requested !== undefined && !models?.includes(requested)) throw new Error('model_not_allowed');
  if (models && !requested && models.length !== 1) throw new Error('model_required');
  return { model: requested ?? models?.[0] };
}

export function resourceHelp(resources: Resources, implicit: boolean, parent?: RequestPane) {
  const lines = ['Every delegate requires a native interactive Herdr UI. If unavailable, report the blocker; do not use a standalone CLI.'];
  if (implicit || Object.keys(resources).some(k => nativeTargets.has(k))) {
    lines.push('Interactive run/batch: use --async then collect RECEIPT, or allow ' + (nativeSeconds + 30) + 's for a synchronous call. pending lists recoverable receipts.');
  }
  if (implicit) lines.push(
    'Only for an explicit request in this Pi turn (not mentions, questions, quotes or refusals):',
    '  run --user-requested --kind <' + [...nativeTargets].join('|') + '> --label TITLE --task TEXT',
    'Omit --model unless the user named an exact ID (e.g. agy --model ID).',
    'Session grant: only on the exact user message "hd permit --kind NAME [--model ID]", run permit with those options. On withdrawal: revoke --kind NAME.');
  if (implicit && parent) for (const kind of nativeTargets) {
    try {
      const { model, grant } = authorize(kind, undefined, parent, false);
      if (grant?.origin) lines.push('Session authorized: --kind ' + kind + (model ? ' (' + model + ')' : ''));
    } catch { /* Only advertise currently verifiable grants. */ }
  }
  for (const [kind, { models }] of Object.entries(resources)) {
    if (nativeTargets.has(kind)) lines.push('--kind ' + kind + ': run/batch.');
    else if (kind !== 'pi') lines.push(kind + ': no interactive adapter; do not dispatch.');
    if (models) lines.push(kind + ' allowed models (select with --model ID): ' + models.join(', '));
  }
  return lines.length ? '\n' + lines.join('\n') : '';
}
