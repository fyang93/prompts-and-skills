import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const session = 'e34b9db2-c77e-433e-aac8-14816259f256';
const task = '再看看';
const rows = (...items: object[]) => items.map(r => JSON.stringify(r) + '\n').join('');

test('native continuation requires both ACK and final cleanup; expiration never hides uncollected replies', async t => {
  const home = mkdtempSync(join(tmpdir(), 'hd-resume-'));
  const old = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    if (old === undefined) delete process.env.HOME;
    else process.env.HOME = old;
    rmSync(home, { recursive: true, force: true });
  });
  const { digest, parentState } = await import('../../../skills/agent-delegation/scripts/state.mts');
  const { acknowledge, bindParent, archiveDelivered, recovered, lifetime } =
    await import('../../../skills/agent-delegation/scripts/pi-recovery.mts');
  const { continuation } = await import('../../../skills/agent-delegation/scripts/native.mts');
  bindParent('owner', 'pane');
  const state = parentState('pane', 'owner');
  const path = join(process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'projects',
    process.cwd().replace(/[^a-zA-Z0-9]/g, '-'), session + '.jsonl');
  for (const order of ['ack', 'cleanup', 'expired']) {
    const receipt = 'native.claude.' + digest(order).slice(0, 32);
    const key = digest(receipt);
    const prior = () => continuation(state, receipt, 'claude');
    const saved = { receipt, kind: 'claude', target: { pane: 'child' }, proof: { path, session } };
    state.write(key, { ...saved, cleanup: 'pending' });
    if (order === 'ack') {
      acknowledge(receipt, true);
      assert.throws(prior, /not_resumable/);
    }
    state.write(key, { ...saved, cleanup: 'closed', closedAt: Date.now() - (order === 'expired' ? lifetime : 0),
      resume: { bytes: 1, hash: digest('x'), after: 'tail', model: 'actual-model' } });
    archiveDelivered(key);
    if (order !== 'ack') {
      assert.throws(prior, /reply_uncollected/);
      assert.equal(recovered(assert.fail)[0].receipt, receipt);
      acknowledge(receipt, true);
    }
    assert.deepEqual(recovered(assert.fail), []);
    if (order === 'expired') assert.throws(prior, /receipt_expired/);
    else assert.equal(prior().model, 'actual-model');
    for (const kind of ['codex', 'opencode']) assert.throws(() => continuation(state, receipt, kind), /not_resumable/);
    state.remove(key);
    assert.throws(prior, /receipt_unavailable/);
  }
});

test('identical prompts require a new turn linked to the exact prior transcript', async () => {
  const { digest } = await import('../../../skills/agent-delegation/scripts/state.mts');
  const { agy, claudeTurn, turnSuffix } = await import('../../../skills/agent-delegation/scripts/transcripts.mts');
  function turn(parentUuid: string | null, id: string, answer: string) {
    const base = { sessionId: session, cwd: process.cwd() };
    return rows({ ...base, type: 'user', parentUuid, uuid: id, message: { content: task } },
      { ...base, type: 'assistant', parentUuid: id, uuid: id + '-answer', message: { role: 'assistant',
        model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: answer }] } });
  }
  const old = turn(null, 'old', 'first');
  const cursor = { bytes: Buffer.byteLength(old), hash: digest(old), after: 'old-answer', model: 'm' };
  const parse = (raw: string) => claudeTurn(turnSuffix(raw, cursor), session, task, { previous: cursor.after });
  assert.throws(() => parse(old));
  assert.throws(() => parse(old + old));
  const next = turn(cursor.after, 'next', 'second');
  assert.throws(() => parse(old.replace('first', 'other') + next), /session_changed/);
  assert.equal(parse(old + next).text, 'second');
  const agyTurn = (i: number) => agy(rows({ type: 'USER_INPUT', step_index: i, source: 'USER_EXPLICIT',
    status: 'DONE', content: '<USER_REQUEST>\n' + task + '\n</USER_REQUEST>' },
    { type: 'PLANNER_RESPONSE', step_index: i + 1, source: 'MODEL', status: 'DONE', model: 'm', content: 'ok' }),
    task, 'm', session, 4);
  assert.throws(() => agyTurn(4));
  assert.equal(agyTurn(5).after, 6);
});
