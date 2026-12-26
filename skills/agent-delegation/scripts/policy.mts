import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { digest, lockGrant, sessionGrants, sessionMarker, type RootSession } from './state.mts';
import { nativeTargets, sessionBinding, type RequestPane } from './parent.mts';

// How long a caller blocks before getting `submitted`; never a limit on the work.
export const foregroundMs = (wake: boolean) => wake ? 120_000 : 360_000;
const home = homedir();
const modelId = /^[\w][\w./:@+-]{0,255}$/;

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

// Pi accepts fuzzy patterns. Check explicit IDs against the live catalogue once per launch or batch.
export async function checkPiModel(requested: string) {
  const { stdout } = await promisify(execFile)('pi', ['--no-extensions', '--list-models'],
    { encoding: 'utf8', timeout: 15000, env: { ...process.env, NO_COLOR: '1' } })
    .catch(() => { throw Error('pi_model_list_unavailable'); });
  for (const row of stdout.split('\n')) {
    const [provider, id, context] = row.trim().split(/\s+/);
    if (id && context && /^\d/.test(context) && provider + '/' + id === requested) return;
  }
  throw Error('exact_pi_model_required');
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

function readGrant(key: string) {
  const saved = sessionGrants.read(key);
  const gen = typeof saved?.gen === 'number' && Number.isSafeInteger(saved.gen) ? saved.gen : 0;
  return { active: saved?.active === true, gen };
}

export async function setSessionGrant(kind: string, parent: RequestPane, active: boolean, expectedGen?: number) {
  checkTarget(kind);
  const { delegated, root } = authority(parent);
  if (delegated || !root) throw Error('root_session_required');
  const key = grantKey(root, kind);
  const release = await lockGrant(key);
  try {
    const current = readGrant(key);
    if (expectedGen !== undefined && current.gen !== expectedGen) throw Error('authorization_changed');
    sessionGrants.write(key, { active, gen: active ? current.gen : current.gen + 1 });
    return { status: active ? 'granted' : current.active ? 'revoked' : 'none', kind };
  } finally { await release(); }
}

export function authorize(kind: string, requested: string | undefined, parent: RequestPane,
  explicitTask?: string): { model?: string; grant: Grant } {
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
    const saved = readGrant(grantKey(root, kind));
    grant.gen = saved.gen;
    if (!saved.active) {
      if (delegated) throw Error(saved.gen ? 'root_grant_revoked' : 'root_grant_required');
      if (!explicitTask?.trim()) throw Error('user_request_required');
      grant.issue = true;
    }
  }

  if (requested !== undefined && !modelId.test(requested)) throw Error('invalid_model');
  return { model: requested, grant };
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
    if (!sameGrant(next.grant, grant)) throw Error();
    if (next.grant.issue && submit) {
      await setSessionGrant(kind, pane, true, next.grant.gen);
    }
  } catch { throw Error('authorization_changed'); }
}

export function resourceHelp(parent?: RequestPane, tern = false) {
  const lines = [tern
    ? 'Tern shortcut: Pi → Pi. Other workflows: references/tern.md or tern COMMAND --help.'
    : 'Herdr: defaults to caller’s harness. Only beyond this shortcut: herdr --skill.'];
  if (!tern) lines.push('One-shot Claude: no background Bash or subagents; shell commands stop at timeout. --keep leaves Claude settings unchanged.');
  const context = !tern && parent?.agent_session ? authority(parent) : undefined;
  if (!tern && !context?.delegated) lines.push(
    'Only for a different harness explicitly requested by the user, register once for this session and its descendants:',
    '  delegate grant --kind NAME  (before delegating; starts no model), or on first direct use:',
    '  delegate run --user-requested --kind <' + ['pi', ...nativeTargets].filter(kind => kind !== context?.caller).join('|') + '> --task TEXT',
    'Reuse without --user-requested. Revoke for the whole session: revoke --kind NAME.');
  else if (!tern) lines.push('Use existing root grants without extra flags. Report missing grants to the parent, not the user.');
  lines.push('run/batch: --model ID or omit for the native default. Pi requires exact provider/id from pi --no-extensions --list-models.');
  return '\n' + lines.join('\n');
}
