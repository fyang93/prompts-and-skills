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
  const { bindParent, cancelReceipt, pointer, recovered, replay, acknowledge, remember, observeReceipt } = await import('../../../skills/agent-delegation/scripts/pi-recovery.mts');
  const { guardSession, parentState, digest } = await import('../../../skills/agent-delegation/scripts/state.mts');
  await t.test('session exclusion follows the native file, not a particular pane', async () => {
    const path = join(home, 'session.jsonl');
    const release = await guardSession(path);
    try { await assert.rejects(guardSession(path), /pane_busy/); } finally { await release(); }
    await (await guardSession(path))();
  });

  await t.test('overlapping cancellation requests expire and receive refusals independently', () => {
    const state = parentState('parent', 'concurrent');
    const key = digest('one receipt');
    state.write(key, { cleanup: 'pending' });
    const first = state.requestCancel(key);
    const old = state.cancelRequests(key)!;
    const second = state.requestCancel(key);
    first.clear();
    assert.equal(old.active(), false);
    old.refuse('cancel_unconfirmed');
    assert.equal(second.refusal(), '');
    const batch = state.cancelRequests(key)!;
    assert.ok(batch.active());
    batch.refuse('user_active');
    assert.equal(second.refusal(), 'user_active');
    assert.equal(batch.active(), false);
    second.clear();
    assert.deepEqual(state.read(key), { cleanup: 'pending' });
  });

  await t.test('Pi receipts require a Pi binding and never reconstruct one from terminal data', async () => {
    bindParent('invalid', 'parent');
    const state = parentState('parent', 'invalid');
    const receipt = 'task.pi.anchor.id', key = digest(receipt);
    const invalid = { receipt, cleanup: 'closed', target: { pane: 'child' }, tern: { pid: process.pid } };
    state.write(key, invalid);
    assert.throws(() => pointer(receipt), /receipt_damaged/);
    await assert.rejects(observeReceipt(receipt, false), /receipt_damaged/);
    assert.deepEqual(state.read(key), invalid);
  });

  await t.test('wait detects a dead Pi owner, preserves proof and never acknowledges a receipt', async () => {
    bindParent('orphan', 'parent');
    const state = parentState('parent', 'orphan');
    const receipt = 'abandoned', key = digest(receipt);
    const pending = { receipt, cleanup: 'pending', target: { pane: 'child' }, pi: { pid: process.pid },
      ownerPid: 2147483647 };
    state.write(key, pending);
    await assert.rejects(observeReceipt(receipt, true), /owner_unavailable/);
    await assert.rejects(replay(receipt), /owner_unavailable/);
    state.write(key, { ...pending, answerHash: 'verified' });
    assert.deepEqual(await observeReceipt(receipt, true), { receipt, status: 'ready' });
    assert.ok(!state.read(key).delivered);
    const view = { workspace: 'w', resources: new Map<string, { terminal: string; state: string }>() };
    assert.deepEqual(recovered(assert.fail, view), []);
    state.write(key, { ...pending, workspace: 'w', pi: { terminal: 'original' } });
    const [orphan] = recovered(assert.fail, view);
    assert.deepEqual([orphan.status, orphan.reason, orphan.resource], ['unconfirmed', 'owner_unavailable', 'gone']);
    view.resources.set('child', { terminal: 'different', state: 'idle' });
    assert.equal(recovered(assert.fail, view)[0].resource, 'changed');
    assert.ok(!state.read(key).delivered);
  });

  const { controlPi, submit, collect } = await import('../../../skills/agent-delegation/scripts/pi-task.mts');
  const { default: bridge } = await import('../../../skills/agent-delegation/scripts/pi-bridge.ts');

  for (const outcome of ['cancelled', 'user_active', 'draft_present', 'close_unconfirmed', 'completed', 'steer', 'takeover']) {
    await t.test('Pi control: ' + outcome, async t => {
      bindParent(outcome, 'parent');
      const path = join(home, outcome + '.jsonl');
      if (!process.env.HERDR_PANE_ID) {
        process.env.HERDR_PANE_ID = 'child';
        t.after(() => { delete process.env.HERDR_PANE_ID; });
      }
      const pane = process.env.HERDR_PANE_ID;
      let idle = true, draft = '', closes = 0, thinking = 'off';
      const rows: object[] = [];
      const events: Record<string, (event?: any, ctx?: any) => void> = {};
      const host: PiTerminal = {
        async inUse() { return false; },
        async open(_session, _title, name, id, socket) {
          bridge({
            registerFlag() {}, getFlag: () => socket, getThinkingLevel: () => thinking,
            on(event: string, handler: () => void) { events[event] = handler; },
            sendUserMessage(task: string, options?: { deliverAs: string }) {
              if (rows.length) assert.equal(options?.deliverAs, 'steer');
              idle = false;
              rows.push(message({ role: 'user', content: task }));
              if (outcome === 'completed') rows.push(message(stop));
              if (outcome === 'steer') rows.push(message({ ...stop, content: [{ type: 'text', text: 'reply-' + task }] }));
              writeFileSync(path, rows.map((row, i) =>
                JSON.stringify({ ...row, id: String(i), parentId: String(i - 1) }) + '\n').join(''));
              events.agent_start();
            },
          } as any);
          for (const stream of [process.stdin, process.stdout]) {
            if (stream.isTTY) continue;
            Object.defineProperty(stream, 'isTTY', { value: true, configurable: true });
            t.after(() => { Reflect.deleteProperty(stream, 'isTTY'); });
          }
          events.session_start({ reason: 'startup' }, {
            sessionManager: { getSessionFile: () => path, getSessionId: () => id },
            hasUI: true, isIdle: () => idle, hasPendingMessages: () => false,
            ui: { getEditorText: () => draft },
            abort() {
              if (outcome === 'user_active') events.input({ source: 'interactive' });
              if (outcome === 'draft_present') draft = 'unsent';
              idle = true;
              events.agent_settled({ aborted: true });
            },
          });
          t.after(() => {
            events.session_shutdown();
            rmSync(dirname(socket), { recursive: true, force: true });
          });
          return { pane, name, id, socket, pid: process.pid, shell: 1, tab: 'tab' };
        },
        async inspect() { return process.pid; },
        async close() {
          closes++;
          if (outcome === 'close_unconfirmed') throw Error('timeout');
        },
      };
      const { receipt } = await submit(host, { name: 'test', task: 'test', keep: outcome !== 'steer', native: [] },
        'workspace', { pane: 'parent', owner: 'owner', root: { agent: 'pi', id: 'root' }, cross: true }, async () => {});
      const abort = (p: ReturnType<typeof pointer>) => controlPi(host, p);
      await assert.rejects(cancelReceipt(receipt, 'other', abort), /wrong_parent/);
      await assert.rejects(abort({ ...pointer(receipt), receipt: 'stale' }), /not_running/);
      if (outcome === 'steer' || outcome === 'takeover') {
        const steer = (task: string, confirm = async () => {}) => controlPi(host, pointer(receipt), { task, confirm });
        draft = 'human draft';
        await assert.rejects(steer('ignore'), /draft_present/);
        draft = '';
        thinking = 'high';
        await assert.rejects(steer('ignore'), /settings_changed/);
        thinking = 'off';
        await assert.rejects(steer('ignore', async () => { throw Error('authorization_changed'); }), /authorization_changed/);
        if (outcome === 'takeover') {
          events.input({ source: 'interactive' });
          await assert.rejects(steer('ignore'), /user_active/);
          idle = true;
          events.agent_settled({ aborted: false });
          assert.equal((await replay(receipt)).reason, 'user_active');
          assert.equal(closes, 0);
          return;
        }
        for (let i = 0; i < 64; i++) await steer('correction-' + i);
        await assert.rejects(steer('limit'), /steer_limit/);
        idle = true;
        events.agent_settled({ aborted: false });
        const final = await replay(receipt, true);
        assert.equal(final.result, 'reply-correction-63');
        assert.equal(final.cleanup, 'closed');
        assert.equal(closes, 1);
        assert.ok(!JSON.stringify(pointer(receipt)).includes('correction-'));
        return;
      }
      const result = cancelReceipt(receipt, 'workspace', abort);
      if (outcome === 'cancelled') {
        assert.equal((await result).status, 'cancelled');
        assert.deepEqual(recovered(assert.fail), []);
      } else {
        await assert.rejects(result, new RegExp(outcome === 'completed' ? 'not_running' : outcome));
        const answer = await collect(host, receipt, true);
        if (outcome === 'completed') assert.equal(answer.result, stop.content[0].text);
        else assert.equal(answer.reason, outcome);
      }
      assert.equal(closes, ['cancelled', 'close_unconfirmed'].includes(outcome) ? 1 : 0);
    });
  }

  for (const [name, entries, reason, kept] of [
    ['normal', [message(stop)], undefined, false],
    ['resident', [message(stop)], undefined, true],
    ['large-tool-result', [message({ role: 'toolResult', content: 'x'.repeat(9 * 1024 * 1024) }), message(stop)], undefined, false],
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
    let closed = 0, checks = 0, refuse = false, drop = false;
    const host: PiTerminal = {
      async inUse() { return false; },
      async open(_session, _title, name, id, socket, args) {
        assert.equal(args.includes('--session'), refuse || drop);
        const server = createServer(client => {
          client.write(JSON.stringify({ id, pid, pane, path, model: 'p/m', thinking: 'off' }) + '\n');
          createInterface({ input: client }).once('line', line => {
            const request = JSON.parse(line);
            if (request.close) {
              checks++;
              assert.equal(request.size, statSync(path).size);
              client.end('closing\n');
              return;
            }
            if (refuse) return client.end('not_ready\n');
            if (drop) return client.destroy();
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
        if (!reason && !refuse) assert.ok(pointer(recovered(assert.fail)[0].receipt).answerHash);
        closed++;
      },
    };
    const { receipt } = await submit(host, { name, task: 'task', model: 'p/m', native: [], keep: name === 'resident' },
      'workspace', { pane: 'parent', owner: 'owner', root: { agent: 'claude', id: 'root' }, cross: true }, async () => {});
    const answer = await replay(receipt, true);
    assert.equal(answer.status, reason ? 'unconfirmed' : 'result_candidate');
    assert.equal(answer.cleanup, kept ? 'kept' : 'closed');
    assert.equal(answer.reason, reason);
    if (reason) {
      assert.equal(pointer(receipt).answerHash, undefined);
      assert.ok(!('result' in answer));
    } else assert.equal(answer.result, stop.content[0].text);
    assert.deepEqual([checks, closed], kept ? [0, 0] : [1, 1]);
    if (!reason) {
      const prior = pointer(receipt);
      const ask = () => submit(host, { name, model: 'p/m', receipt, native: [], task: 'next' },
        'workspace', { pane: 'parent', owner: 'owner', root: { agent: 'claude', id: 'root' } }, async () => {});
      await assert.rejects(ask(), /reply_uncollected/);
      if (kept) {
        await assert.rejects(collect(host, receipt, false, true), /reply_uncollected/);
      } else {
        t.mock.method(Date, 'now', () => prior.closedAt! + 86400001);
        assert.throws(() => pointer(receipt, true), /receipt_expired/);
        assert.equal((await collect(host, receipt)).result, stop.content[0].text);
        t.mock.restoreAll();
        // The collector has proof while cleanup is blocked. Run both orders
        // with a stale finalizer snapshot: neither fact may erase the other.
        for (const first of ['ack', 'cleanup']) {
          const probe = { ...prior, receipt: first };
          remember({ ...probe, cleanup: 'pending' });
          if (first === 'ack') acknowledge(first, true);
          remember(probe);
          if (first === 'cleanup') acknowledge(first, true);
          assert.equal(pointer(first, true).cleanup, 'closed');
          assert.equal(pointer(first, true).delivered, true);
          assert.ok(!recovered(assert.fail).some(row => row.receipt === first));
        }
        const state = parentState('parent', name);
        const key = digest('native');
        state.write(key, { receipt: 'native', cleanup: 'pending' });
        acknowledge('native', true);
        state.write(key, { receipt: 'native', cleanup: 'kept' });
        assert.equal(state.read(key).delivered, true);
        state.remove(key);
      }
      acknowledge(receipt, true);
      refuse = true;
      await assert.rejects(ask(), /not_ready/);
      assert.equal(pointer(receipt, true).cleanup, prior.cleanup);
      assert.equal(recovered(assert.fail).length, kept ? 1 : 0);
      if (kept) {
        assert.equal((await collect(host, receipt, false, true)).status, 'closed');
        assert.equal(closed, 1);
      } else {
        assert.equal(closed, 2); // failed restore also cleaned up
        const now = Date.now();
        t.mock.method(Date, 'now', () => now + 86400001);
        assert.throws(() => pointer(receipt, true), /receipt_expired/);
        t.mock.restoreAll();
        refuse = false;
        drop = true;
        const lost = await ask();
        assert.ok('reason' in lost && lost.reason === 'submission_unconfirmed');
        assert.throws(() => pointer(receipt, true), /receipt_unavailable/);
        assert.equal(recovered(assert.fail)[0].receipt, lost.receipt);
      }
      return;
    }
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
