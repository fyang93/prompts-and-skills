// Loaded only in a delegated interactive Pi. The socket lives in a fresh
// owner-only directory. No prompt goes through argv, paste or the editor.
import { rmdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { createServer, type Socket } from 'node:net';
import { createInterface } from 'node:readline';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export default function delegation(pi: ExtensionAPI) {
  pi.registerFlag('delegation-socket', { type: 'string', description: 'Private delegation channel' });
  let turn: Socket | undefined;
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
          const { size, task, model, thinking, close } = JSON.parse(line);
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
          turn = client;
          pi.sendUserMessage(task);
        } catch {
          if (turn === client) turn = undefined;
          client.end('not_ready\n');
        }
      });
    });
    server.on('error', () => server.close());
    server.listen(socket);
    pi.on('session_shutdown', () => {
      server.close();
      turn?.destroy();
      // Manual tab closure may have no waiting dispatcher.
      if (socket.startsWith('/tmp/pi-delegate-')) {
        try { rmdirSync(dirname(socket)); } catch { /* not empty or already removed */ }
      }
    });
  });
  pi.on('agent_start', () => { turn?.write('started\n'); });
  pi.on('agent_settled', () => {
    turn?.write('settled\n');
    turn = undefined;
  });
}
