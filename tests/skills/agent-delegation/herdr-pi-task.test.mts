import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import type { PiTerminal } from '../../../skills/agent-delegation/scripts/pi-task.mts';

const stop = { role: 'assistant', provider: 'p', model: 'm', stopReason: 'stop',
  content: [{ type: 'text', text: ' original answer\n' }] };
const message = (message: object) => ({ type: 'message', message });

test('Pi settlement binds proof or keeps unverified work available by receipt', async t => {
  const home = mkdtempSync(join(tmpdir(), 'pi-task-'));
  const original = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    if (original === undefined) delete process.env.HOME;
    else process.env.HOME = original;
    rmSync(home, { recursive: true, force: true });
  });
  const { bindParent, pointer, recovered, replay } = await import('../../../skills/agent-delegation/scripts/pi-recovery.mts');
  const { submit, collect } = await import('../../../skills/agent-delegation/scripts/pi-task.mts');

  for (const [name, entries, reason, kept] of [
    ['normal', [message(stop)], undefined, false],
    ['oversized', [message({ role: 'toolResult', content: 'x'.repeat(9 * 1024 * 1024) }), message(stop)], 'pi_turn_too_large', true],
    ['custom', [{ type: 'custom_message', content: 'not the answer' }, message(stop)], 'pi_custom_message', true],
    ['length', [message({ ...stop, stopReason: 'length' })], 'pi_turn_truncated', true],
    ['aborted', [message({ ...stop, stopReason: 'aborted' })], 'pi_turn_aborted', false],
    ['error', [message({ ...stop, stopReason: 'error' })], 'pi_turn_error', false],
    ['ambiguous', [message({ ...stop, stopReason: 'error' }), message(stop)], 'reply_unverified', true],
    ['wrong-model', [message({ ...stop, model: 'other' })], 'reply_unverified', true],
  ] as const) await t.test(name, async t => {
    bindParent(name, 'parent');
    const path = join(home, name + '.jsonl');
    const pane = 'child', pid = process.pid;
    let closed = 0, checks = 0;
    const host: PiTerminal = {
      async open(_session, _title, name, id, socket) {
        const server = createServer(client => {
          client.write(JSON.stringify({ id, pid, pane, path }) + '\n');
          createInterface({ input: client }).once('line', line => {
            const request = JSON.parse(line);
            if (request.close) {
              checks++;
              assert.equal(request.size, statSync(path).size);
              client.end('closing\n');
              return;
            }
            const records = [message({ role: 'user', content: request.task }), ...entries];
            writeFileSync(path, records.map((entry, i) =>
              JSON.stringify({ ...entry, id: String(i), parentId: String(i - 1) }) + '\n').join(''));
            client.write('started\nsettled\n');
          });
        });
        server.listen(socket);
        await once(server, 'listening');
        t.after(() => {
          server.close();
          rmSync(dirname(socket), { recursive: true, force: true });
        });
        return { pane, name, id, socket, pid, shell: 1, tab: 'tab' };
      },
      async inspect() { return pid; },
      async close() {
        if (!reason) assert.ok(pointer(recovered(assert.fail)[0].receipt).answerHash);
        closed++;
      },
    };
    const { receipt } = await submit(host, { name, task: 'task', model: 'p/m', native: [] },
      'workspace', { pane: 'parent', owner: 'owner', cross: true }, async () => {});
    const answer = await replay(receipt, true);
    assert.equal(answer.status, reason ? 'unconfirmed' : 'result_candidate');
    assert.equal(answer.cleanup, kept ? 'kept' : 'closed');
    assert.equal(answer.reason, reason);
    if (reason) {
      assert.equal(pointer(receipt).answerHash, undefined);
      assert.ok(!('result' in answer));
    } else assert.equal(answer.result, stop.content[0].text);
    assert.deepEqual([checks, closed], kept ? [0, 0] : [1, 1]);
    const collected = await collect(host, receipt);
    assert.deepEqual(collected, { ...answer, cleanup: kept ? 'kept' : 'recovered' });
    if (kept) {
      assert.deepEqual([checks, closed], [0, 0]);
      assert.deepEqual(recovered(assert.fail), [{ receipt, pane, recovered: false }]);
      assert.deepEqual(await collect(host, receipt, false, true), { status: 'closed', pane, receipt });
    }
    assert.deepEqual([checks, closed], [1, 1]);
  });
});
