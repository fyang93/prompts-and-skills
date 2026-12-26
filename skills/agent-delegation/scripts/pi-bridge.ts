// Loaded only in a delegated interactive Pi. The socket lives in a fresh
// owner-only directory. No prompt goes through argv, paste or the editor.
import { rmdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { createServer, type Socket } from 'node:net';
import { createInterface } from 'node:readline';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export default function delegation(pi: ExtensionAPI) {
  pi.registerFlag('delegation-socket', { type: 'string', description: 'Private delegation channel' });
  let turn: { client: Socket; receipt: string; cancelling?: boolean; userActive?: boolean } | undefined;
  pi.on('input', event => {
    if (turn && event.source !== 'extension') turn.userActive = true;
  });
  pi.on('session_start', (event, ctx) => {
    const socket = pi.getFlag('delegation-socket');
    const path = ctx.sessionManager.getSessionFile();
    if (event.reason !== 'startup' || typeof socket !== 'string' || !path || !ctx.hasUI ||
        !process.stdin.isTTY || !process.stdout.isTTY) return;
    const server = createServer(client => {
      client.on('error', () => client.destroy());
      const lines = createInterface({ input: client });
      client.write(JSON.stringify({ pane: process.env.HERDR_PANE_ID || process.env.TERN_PANE, pid: process.pid, path,
        id: ctx.sessionManager.getSessionId(), model: ctx.model && ctx.model.provider + '/' + ctx.model.id,
        thinking: pi.getThinkingLevel() }) + '\n');
      lines.on('line', line => {
        try {
          const { size, task, model, thinking, close, receipt, cancel } = JSON.parse(line);
          if (cancel) {
            // A kept pane can serve many turns. Match this exact dispatch,
            // not just the session, and refuse user input or queued work.
            if (!turn || turn.receipt !== cancel || ctx.isIdle()) return client.end('not_running\n');
            if (turn.userActive || ctx.hasPendingMessages()) return client.end('user_active\n');
            if (ctx.ui.getEditorText()) return client.end('draft_present\n');
            if (!turn.cancelling) {
              turn.cancelling = true;
              ctx.abort();
            }
            return client.end('cancelling\n');
          }
          if (turn || !ctx.isIdle() || ctx.hasPendingMessages() ||
              (statSync(path, { throwIfNoEntry: false })?.size ?? 0) !== size) throw Error();
          if (close) {
            if (ctx.ui.getEditorText()) return client.end('draft_present\n');
            client.end('closing\n');
            // Tern owns the process; Herdr owns the shell and its pane.
            if (close === 'exit') ctx.shutdown();
            return;
          }
          if (typeof task !== 'string' || !task.trim() ||
              (thinking && pi.getThinkingLevel() !== thinking) ||
              (model && ctx.model?.provider + '/' + ctx.model?.id !== model)) throw Error();
          if (!receipt) throw Error();
          turn = { client, receipt };
          pi.sendUserMessage(task);
        } catch {
          if (turn?.client === client) turn = undefined;
          client.end('not_ready\n');
        }
      });
    });
    server.on('error', () => server.close());
    server.listen(socket);
    pi.on('session_shutdown', () => {
      server.close();
      turn?.client.destroy();
      // Manual tab closure may have no waiting dispatcher.
      if (socket.startsWith('/tmp/pi-delegate-')) {
        try { rmdirSync(dirname(socket)); } catch { /* not empty or already removed */ }
      }
    });
  });
  pi.on('agent_start', () => { turn?.client.write('started\n'); });
  pi.on('agent_settled', event => {
    if (!turn) return;
    let outcome = 'settled';
    if (turn.cancelling && turn.userActive) outcome = 'user_active';
    else if (turn.cancelling && event.aborted) outcome = 'cancelled';
    turn.client.write(outcome + '\n');
    turn = undefined;
  });
}
