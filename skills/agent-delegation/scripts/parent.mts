import { isAbsolute, basename, resolve } from 'node:path';
import { piPath } from './pi-reply.mts';
import { requireData } from './transcripts.mts';

export type RequestPane = {
  pane_id: string; agent?: string; tokens?: Record<string, string>;
  agent_session?: { agent: string; kind: string; source: string; value: string };
};

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const nativeTargets = new Set(['claude', 'codex', 'opencode', 'agy']);

// Validate the hook binding independently of transcript availability. A pane
// label, model or process name alone never identifies the initiating harness.
export function sessionBinding(p: RequestPane): { agent: string; id: string; path?: string } {
  const s = p.agent_session;
  requireData(typeof p.pane_id === 'string' && p.pane_id.trim() && s && typeof s.agent === 'string' &&
    typeof s.value === 'string' && s.value && (p.agent === undefined || p.agent === s.agent));
  const { agent, kind, value } = s;
  if (agent === 'pi') {
    if (s.source === 'tern:pi' && p.pane_id.startsWith('tern:') && kind === 'path' &&
        isAbsolute(value) && value.endsWith('.jsonl')) return { agent, id: value };
    return { agent, id: piPath(s) };
  }
  requireData(s.source === 'herdr:' + (agent === 'agy' ? 'antigravity_cli' : agent));
  if (agent === 'opencode') {
    requireData(kind === 'id' && /^ses_[\w-]+$/.test(value));
    return { agent, id: value };
  }
  requireData(nativeTargets.has(agent));
  if (kind === 'id') {
    requireData(uuid.test(value));
    return { agent, id: value };
  }
  requireData(kind === 'path' && isAbsolute(value) && resolve(value) === value);
  const id = agent === 'agy'
    ? value.match(/\/brain\/([^/]+)\/\.system_generated\/logs\/transcript(?:_full)?\.jsonl$/)?.[1]
    : agent === 'codex' ? basename(value).match(/^rollout-.*-([\da-f-]{36})\.jsonl$/i)?.[1]
    : basename(value, '.jsonl');
  requireData(value.endsWith('.jsonl') && id && uuid.test(id));
  return { agent, id, path: value };
}

export function parentKind(p: RequestPane): string {
  return sessionBinding(p).agent;
}
