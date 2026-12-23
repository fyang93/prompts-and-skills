import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parentKind, sessionBinding } from '../../../skills/agent-delegation/scripts/parent.mts';

test('sessionBinding validates hook bindings and identifies parent harness', () => {
  const uuid = '00000000-0000-4000-8000-000000000123';
  assert.equal(parentKind({
    pane_id: 'p1', agent: 'claude',
    agent_session: { agent: 'claude', kind: 'id', source: 'herdr:claude', value: uuid },
  }), 'claude');
  assert.equal(sessionBinding({
    pane_id: 'p1', agent: 'agy',
    agent_session: { agent: 'agy', kind: 'id', source: 'herdr:antigravity_cli', value: uuid },
  }).id, uuid);
  assert.equal(parentKind({
    pane_id: 'p1', agent: 'opencode',
    agent_session: { agent: 'opencode', kind: 'id', source: 'herdr:opencode', value: 'ses_abc123' },
  }), 'opencode');
  assert.equal(parentKind({
    pane_id: 'tern:1', agent: 'pi',
    agent_session: { agent: 'pi', kind: 'path', source: 'tern:pi', value: '/tmp/session.jsonl' },
  }), 'pi');
  assert.throws(() => sessionBinding({
    pane_id: 'p1', agent: 'claude',
    agent_session: { agent: 'claude', kind: 'id', source: 'unverified', value: uuid },
  }));
});
