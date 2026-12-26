// node --test tests/skills/agent-delegation/herdr-reply.test.mts
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { failedTurnEnd, piAnchor, piReply, promptHash } from '../../../skills/agent-delegation/scripts/pi-reply.mts';

import { claude } from '../../../skills/agent-delegation/scripts/transcripts.mts';

test('Claude parallel tool siblings retain provenance after cd and a follow-up', () => {
  const cwd = process.cwd(), sessionId = 'review';
  const tool = (id: string, parentUuid: string) => ({
    type: 'assistant', uuid: id, parentUuid, message: { role: 'assistant', stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id }] },
  });
  const output = (id: string) => ({
    type: 'user', uuid: 'output-' + id, parentUuid: id, sourceToolAssistantUUID: id,
    message: { content: [{ type: 'tool_result', tool_use_id: id }] },
  });
  const read = (second = output('one'), dir = join(cwd, 'tests')) => claude([
    { type: 'user', uuid: 'start', parentUuid: null, message: { content: 'review' }, cwd },
    tool('one', 'start'), tool('two', 'one'), output('two'), second,
    { type: 'assistant', uuid: 'end', parentUuid: 'output-one', message: {
      role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'first' }] } },
    { type: 'user', uuid: 'later', parentUuid: 'end', message: { content: 'more' } },
  ].map(r => JSON.stringify({ sessionId, cwd: dir, ...r }) + '\n').join(''), sessionId, 'review');
  assert.equal(read(), 'first');
  assert.throws(() => read({ ...output('one'), parentUuid: 'two' }), /session_unconfirmed/);
  assert.throws(() => read(output('one'), cwd + '-other'), /session_unconfirmed/);
});

const user = { role: 'user', content: 'task' };
const assistant = { role: 'assistant', provider: 'p', model: 'm', content: [] };
const error = { ...assistant, stopReason: 'error' };
const stop = { ...assistant, stopReason: 'stop', content: [{ type: 'text', text: 'answer' }] };
const retry = { type: 'context_edit', targetId: '1', replacement: null };

test('turn delivery and safe cleanup have different acceptance criteria', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-turn-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'turn.jsonl');
  const anchor = piAnchor(path, 'task');
  function turn(...messages: object[]) {
    const data = messages.map((entry, i) => JSON.stringify({
      id: String(i), parentId: String(i - 1),
      ...('type' in entry ? entry : { type: 'message', message: entry }),
    }) + '\n').join('');
    writeFileSync(path, data);
    return Buffer.byteLength(data);
  }
  const reply = () => piReply(path, anchor, async () => {}, 'p/m');
  turn(user, { ...assistant, stopReason: 'toolUse' }, { role: 'toolResult' },
    { role: 'system', content: '', toolsAdded: [{ name: 'lookup' }] }, stop);
  assert.equal(await reply(), 'answer');
  turn(user, stop, { type: 'model_change', provider: 'p', modelId: 'other' });
  assert.equal(await reply(), 'answer'); // collection must not rewrite history
  await assert.rejects(piReply(path, anchor, async () => {}, 'p/m', true), /model_changed/);
  turn(user, stop, { type: 'model_change', provider: 'p', modelId: 'other' },
    { type: 'model_change', provider: 'p', modelId: 'm' });
  assert.equal(await piReply(path, anchor, async () => {}, 'p/m', true), 'answer');
  const adjust = { role: 'user', content: 'amend' };
  const second = { role: 'user', content: 'second' };
  const final = { ...stop, content: [{ type: 'text', text: 'updated' }] };
  const steers = ['amend', 'second'].map(promptHash);
  const updated = () => piReply(path, anchor, async () => {}, 'p/m', false, steers);
  const size = turn(user, stop, adjust, { ...assistant, stopReason: 'toolUse' }, second, final);
  assert.equal(await updated(), 'updated');
  assert.equal(await failedTurnEnd(path, anchor, true, steers), size);
  await assert.rejects(reply(), /pi_turn_unconfirmed/);
  for (const rows of [
    [user, stop], [user, second, adjust, final], [user, adjust, adjust, final],
    [user, adjust, second, adjust, final], [user, adjust, { ...second, content: 'human' }, final],
  ]) {
    turn(...rows);
    await assert.rejects(updated(), /pi_turn_unconfirmed/);
    await assert.rejects(failedTurnEnd(path, anchor, true, steers), /pi_turn_unconfirmed/);
  }
  turn(user, stop, adjust, second);
  await assert.rejects(updated(), /pi_turn_unconfirmed/); // no stale provisional reply
  turn(user, adjust, second, { ...stop, model: 'other' });
  await assert.rejects(updated(), /pi_turn_unconfirmed/);
  turn(user, { role: 'toolResult', content: 'x'.repeat(16 * 1024 * 1024) }, stop);
  await assert.rejects(reply(), /pi_record_too_large/);
  await assert.rejects(failedTurnEnd(path, anchor), /pi_record_too_large/);
  turn(user, { ...stop, content: [{ type: 'text', text: 'x'.repeat(8 * 1024 * 1024 + 1) }] });
  await assert.rejects(reply(), /pi_reply_too_large/);
  turn(user, error, retry, stop);
  assert.equal(await reply(), 'answer');

  for (const stopReason of ['aborted', 'error']) {
    const failed = { ...assistant, stopReason };
    const end = turn(user, failed);
    await assert.rejects(reply(), { message: 'pi_turn_' + stopReason, failedEnd: end });
    // A new turn during recheck invalidates even an explicit failure.
    await assert.rejects(piReply(path, anchor, async () => turn(user, failed, user), 'p/m'), /pi_turn_unconfirmed/);
  }
  for (const records of [
    [user, error, stop], [user, error, { ...retry, targetId: '0' }, stop],
    [user, { ...assistant, stopReason: 'aborted' }, stop], [user, { ...stop, model: 'other' }],
    [user, { role: 'system', content: 'unknown instruction' }, stop],
  ]) {
    const end = turn(...records);
    await assert.rejects(reply(), /pi_turn_unconfirmed/);
    assert.equal(await failedTurnEnd(path, anchor), end);
  }
  turn(user, stop);
  const next = piAnchor(path, 'follow-up');
  await assert.rejects(failedTurnEnd(path, next, true), /pi_turn_unconfirmed/);
  for (const records of [[user, stop, user], [{ ...user, content: 'other' }, stop]]) {
    turn(...records);
    await assert.rejects(reply(), /pi_turn_unconfirmed/);
    await assert.rejects(failedTurnEnd(path, anchor), /pi_turn_unconfirmed/);
  }
});
