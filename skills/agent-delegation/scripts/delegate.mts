import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { parentState } from './state.mts';
import { nativeTargets, parentKind } from './parent.mts';
import { authorize, checkPiModel, confirmGrant, piNeedsTrustFallback, resourceHelp, sameGrant, setSessionGrant, type Grant } from './policy.mts';
import { acknowledge, bindParent, cancelReceipt, observeReceipt, pointer, recovered, running } from './pi-recovery.mts';
import { controlPi, collect, dispatch, submit } from './pi-task.mts';
import { herdr, herdrParent, herdrTerminal, resources as herdrResources, type Pane } from './herdr.mts';
import { ternParent, ternTerminal, resources as ternResources } from './tern.mts';

const nativeReceipt = /^native\.[a-z]+\.[0-9a-f]{32}$/;
const receiptPattern = /^[a-z][a-z0-9_-]{0,31}\.pi\.p\d{1,16}-[a-f0-9]{24}\.[a-f0-9]{24}(?:\.[\w-]{1,342})?$/;
const inTern = !process.env.HERDR_ENV && !process.env.HERDR_PANE_ID && !!process.env.TERN_PANE;
const terminal = inTern ? ternTerminal : herdrTerminal;
const thinkingLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const help = `submitted ≠ done. Verify replies; never resend uncertain work or approve prompts.
Same parent + directory. delegate status | delegate cancel RECEIPT.
Running Pi: delegate steer RECEIPT --task "Correction" (same receipt; queued ≠ done). Don't type into its tab.
--keep only on request; delegate close RECEIPT for kept Pi.
run/batch: --label TITLE (public; all or none), --model ID (Pi: exact provider/id from pi --no-extensions --list-models).
Pi run/batch: --thinking ${thinkingLevels.join('|')} or omit for default.`;
const consumed = new Map<string, boolean>();

function recordDelivery(receipt: string, answer: { status: string; cleanup?: string }, pi: boolean) {
  if (answer.status === 'submitted' || answer.status === 'cancelled') return;
  const retain = answer.cleanup === 'pending' || answer.cleanup === 'unconfirmed' ||
    (answer.cleanup === 'kept' || (pi && answer.status === 'result_candidate')) ||
    (answer.status === 'result_candidate' && answer.cleanup === 'closed' && /^native\.(claude|agy)\./.test(receipt));
  if (!retain || (!pi && answer.cleanup === 'kept') || 'result' in answer || 'candidate' in answer) consumed.set(receipt, retain);
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function piArgs(args: string[], thinking: string[] = []) {
  // Don't let a second parser override model selection or resume an unrelated session.
  const options = [...thinking.flatMap(level => ['--thinking', level]), ...args.slice(1)];
  let hasThinking = false;
  for (let i = 0; i < options.length; i++) {
    if (['--no-mcp', '--no-tools', '--no-builtin-tools', '--no-skills', '--no-prompt-templates'].includes(options[i])) continue;
    if (options[i] === '--thinking') {
      check(!hasThinking && thinkingLevels.includes(options[++i]), 'invalid_thinking');
      hasThinking = true;
      continue;
    }
    check(['--tools', '--exclude-tools', '--append-system-prompt'].includes(options[i]) &&
      options[++i] && !options[i].startsWith('-'), 'invalid_pi_option');
  }
  check(Buffer.byteLength(JSON.stringify(options)) <= 8192, 'pi_options_too_large');
  return options;
}

async function main() {
  let argv = process.argv.slice(2);
  const worker = argv.length === 1 && argv[0] === 'internal-pi';
  let expected: Grant | undefined;
  if (worker) {
    let raw = '';
    for await (const part of process.stdin.setEncoding('utf8')) raw += part;
    ({ argv, grant: expected } = JSON.parse(raw));
    check(expected && Array.isArray(argv) && argv.every(s => typeof s === 'string'), 'invalid_command');
  }
  if (argv[0] === '--help' || (argv[1] === '--help' && ['run', 'batch', 'collect', 'ask', 'steer', 'status', 'close', 'cancel', 'wait', 'grant', 'revoke'].includes(argv[0]))) {
    const parent = process.env.HERDR_PANE_ID ? await herdrParent().catch(() => undefined) : undefined;
    const options = argv[1] === '--help' && (argv[0] === 'run' || argv[0] === 'batch')
      ? '\nPi run: --name NAME; run/batch: -- PI_ARGS (e.g. --tools read --no-mcp).' : '';
    return resourceHelp(parent, inTern) + '\n' + help + options;
  }
  const supervising = argv.length === 1 && argv[0] === 'internal-native';
  const original = argv.slice();
  const boundary = argv.indexOf('--');
  const native = boundary < 0 ? [] : argv.splice(boundary);
  check(native.length !== 1, 'missing_native_args');
  const { positionals: [command, token, ...extra], values } = parseArgs({
    args: argv, allowPositionals: true, options: {
      thinking: { type: 'string', multiple: true },
      task: { type: 'string' }, name: { type: 'string' }, async: { type: 'boolean' }, keep: { type: 'boolean' },
      'user-requested': { type: 'boolean' }, kind: { type: 'string' }, model: { type: 'string' }, label: { type: 'string', multiple: true },
    },
  });
  check(supervising || ['batch', 'run', 'collect', 'ask', 'steer', 'status', 'close', 'cancel', 'wait', 'pending', 'grant', 'revoke'].includes(command), 'invalid_command');
  check(!worker || ['batch', 'run', 'ask'].includes(command), 'invalid_command');
  const parent: Pane = await (inTern ? ternParent() : herdrParent());
  const session = parent.agent_session?.value;
  bindParent(session, parent.pane_id, parent.agent_session?.agent === 'pi', command !== 'status');
  if (supervising) {
    check(!inTern, 'not_wrapped');
    const { supervise } = await import('./native.mts');
    return supervise(parent);
  }
  if (command === 'grant' || command === 'revoke') {
    check(!inTern, 'not_wrapped');
    check(token === undefined && !native.length && Object.keys(values).length === 1 && typeof values.kind === 'string', 'invalid_' + command);
    return setSessionGrant(values.kind, parent, command === 'grant');
  }
  if (command === 'status') {
    check(token === undefined && !native.length && !Object.keys(values).length, 'invalid_status');
    const resources = await (inTern ? ternResources : herdrResources)(parent.workspace_id!);
    return recovered(() => { throw Error('receipt_damaged'); }, { workspace: parent.workspace_id!, resources });
  }
  if (command === 'pending') {
    check(token === undefined && !native.length && !Object.keys(values).length, 'invalid_pending');
    const errors: unknown[] = [];
    const saved = recovered(() => errors.push(failure(Error('receipt_damaged'), {})));
    return [...errors, ...saved];
  }
  async function handoff(grant: Grant) {
    const sent = await dispatch(original, grant);
    const result = (item: { status: string; receipt: string; pane?: string }) => {
      if (item.status !== 'submitted') process.exitCode = 1;
      else {
        if (item.pane) {
          try { process.stderr.write(`receipt=${item.receipt} pane=${item.pane}\n`); } catch {}
        }
        if (!values.async) return collectPi(item.receipt, !!values.keep, false, true);
      }
      return item;
    };
    return Array.isArray(sent) ? Promise.all(sent.map(result)) : result(sent);
  }
  async function confirm(task: string, grant: Grant, model?: string) {
    if (!inTern) return confirmGrant({ task, model, kind: 'pi', grant }, herdr, true);
    const next = authorize('pi', model, await ternParent());
    check(!grant.cross && sameGrant(next.grant, grant), 'authorization_changed');
  }
  async function send(task: string, name: string, grant: Grant, model?: string, receipt?: string,
    title?: string, options: string[] = []) {
    try {
      check(expected && sameGrant(expected, grant), 'authorization_changed');
      const args = [...options];
      if (piNeedsTrustFallback()) args.unshift('--no-approve');
      if (model) args.unshift('--model', model);
      return await submit(terminal, { task, name, model, receipt, title, native: args, options, keep: values.keep },
        parent.workspace_id!, grant, () => confirm(task, grant, model));
    } catch (error) { return failure(error, { receipt }); }
  }
  if (command === 'steer') {
    check(receiptPattern.test(token) && values.task?.trim() && Object.keys(values).length === 1 &&
      !extra.length && !native.length, 'invalid_receipt');
    const saved = running(token, parent.workspace_id);
    const task = promptFor(values.task);
    const { grant } = authorize('pi', saved.target.model, parent);
    await controlPi(terminal, saved, { task, confirm: () => confirm(task, grant, saved.target.model) });
    return { status: 'queued', receipt: token, pane: saved.target.pane };
  }
  if (['collect', 'ask', 'close', 'cancel', 'wait'].includes(command)) {
    const keys = command === 'ask' ? ['task', 'async', 'keep', 'user-requested'] : command === 'collect' ? ['keep', 'async'] : [];
    const receipts = [token, ...extra];
    check(!native.length && (!extra.length || command === 'collect' || command === 'wait') && Object.keys(values).every(k => keys.includes(k)) &&
      (command !== 'ask' || values.task?.trim()) && receipts.every(r => receiptPattern.test(r) ||
        (command !== 'close' && !values.keep && nativeReceipt.test(r))) &&
      new Set(receipts).size === receipts.length, 'invalid_receipt');
    const jobs = receipts.map(async receipt => {
      const [name, type, , , id] = receipt.split('.');
      check(type === 'pi' ? receiptPattern.test(receipt) : nativeTargets.has(type), 'invalid_receipt');
      if (command === 'cancel') {
        try {
          check(type === 'pi' || !inTern, 'not_wrapped');
          return await cancelReceipt(receipt, parent.workspace_id, saved => controlPi(terminal, saved));
        } catch (error) { return failure(error, { receipt }); }
      }
      if (command === 'wait' || (command === 'collect' && values.async)) {
        try {
          const state = await observeReceipt(receipt, command === 'wait');
          if (command === 'wait' || state.status !== 'ready') return state;
        } catch (error) { return failure(error, { receipt }); }
      }
      const model = id ? Buffer.from(id, 'base64url').toString() : undefined;
      if (type !== 'pi') {
        check(!inTern && !worker, 'not_wrapped');
        const isPi = parentKind(parent) === 'pi';
        if (command === 'collect') return nativeJob(receipt, session, undefined, values.async, isPi);
        const { continuation } = await import('./native.mts');
        const prior = continuation(parentState(parent.pane_id, session), receipt, type);
        const task = promptFor(values.task!);
        const { grant, model } = authorize(type, prior.model, parent, values['user-requested'] ? task : undefined);
        return nativeJob('native.' + type + '.' + randomBytes(16).toString('hex'), session,
          { kind: type, task, grant, model, prior: receipt }, values.async, isPi);
      }
      if (command !== 'ask') return collectPi(receipt, !!values.keep, command === 'close');
      const task = promptFor(values.task!);
      const requested = values['user-requested'] ? task : undefined;
      const { grant } = authorize(type, model, parent, requested);
      if (!worker) return handoff(grant);
      const { resume } = pointer(receipt, true);
      check(resume, 'not_resumable');
      // The terminal's implicit model may come from a Pi extension not
      // visible to --no-extensions. Retain the original selection mode;
      // the child bridge also checks the actual provider, id and thinking.
      if (model !== undefined) await checkPiModel(model);
      const args = piArgs(['--', ...resume.options], resume.options.includes('--thinking') ? [] : [resume.thinking]);
      return send(task, name, grant, model, receipt, undefined, args);
    });
    return extra.length ? Promise.all(jobs) : jobs[0];
  }
  const batch = command === 'batch';
  const tasks = batch ? [token, ...extra] : [values.task ?? ''];
  if (batch) check(values.name === undefined && values.task === undefined && tasks.every(t => t?.trim()), 'invalid_batch');
  else check(token === undefined && values.task?.trim() &&
    (values.name === undefined || /^[a-z][a-z0-9_-]{0,31}$/.test(values.name)), 'invalid_run');

  // Labels are public UI, never identity or excerpts of private task text.
  const titles = values.label?.map(s => s.trim());
  check(!titles || (titles.length === tasks.length && titles.every(s =>
    s && !s.startsWith('-') && [...s].length <= 48 && !/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(s))), 'invalid_label');
  const kind = values.kind ?? parentKind(parent);
  const explicit = values['user-requested'];
  check(!explicit || (!batch && values.kind), 'invalid_user_request');
  const prompts = tasks.map(promptFor);
  const { model, grant } = authorize(kind, values.model, parent, explicit ? prompts[0] : undefined);
  check(kind === 'pi' || (!native.length && values.name === undefined && !values.thinking), 'invalid_native_options');
  const isPiParent = parentKind(parent) === 'pi';
  if (kind === 'pi') {
    if (!worker) return handoff(grant);
    const args = piArgs(native, values.thinking);
    if (model !== undefined) await checkPiModel(model);
    const jobs = prompts.map((task, i) => send(task, values.name ?? 'pi-task-' + randomBytes(4).toString('hex'),
      grant, model, undefined, titles?.[i] ?? values.name, args));
    return batch ? Promise.all(jobs) : jobs[0];
  }
  check(!inTern && !worker, 'not_wrapped');
  const jobs = prompts.map((task, i) => nativeJob('native.' + kind + '.' + randomBytes(16).toString('hex'), session,
    { kind, model, task, grant, keep: values.keep, title: titles?.[i] }, values.async, isPiParent));
  return batch ? Promise.all(jobs) : jobs[0];
}

async function nativeJob(receipt: string, session?: string,
  job?: Parameters<typeof import('./native.mts').nativeResult>[2], background?: boolean, parentIsPi = true) {
  try {
    const { nativeResult } = await import('./native.mts');
    const answer = await nativeResult(receipt, session, job, background, parentIsPi);
    recordDelivery(receipt, answer, false);
    if (answer.status === 'unconfirmed') process.exitCode = 1;
    return answer;
  } catch (error) { return failure(error, { receipt }); }
}

async function collectPi(receipt: string, keep: boolean, close: boolean, direct = false) {
  try {
    const result = await collect(terminal, receipt, keep, close, direct);
    if (result.status === 'unconfirmed') process.exitCode = 1;
    recordDelivery(receipt, result, true);
    return result;
  } catch (error) { return failure(error, { receipt }); }
}

function promptFor(task: string) {
  // Pi trims whitespace before interpreting shell (!) and slash commands.
  return /^[!/-]/.test(task.trimStart()) ? 'Task: ' + task : task;
}

function failure(error: unknown, { pane, receipt }: { pane?: string; receipt?: string }) {
  process.exitCode = 1;
  const reason = error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : 'invalid_request_or_response';
  if (error instanceof Error && 'pane' in error && typeof error.pane === 'string') pane = error.pane;
  const documented = ['not_wrapped', 'interactive_adapter_required', 'pi_parent_required', 'pi_session_required',
    'root_grant_required', 'root_grant_revoked', 'delegation_root_unknown'];
  const reference = documented.includes(reason) ? 'references/' + (inTern ? 'tern' : 'herdr') + '.md' : undefined;
  return { status: 'unconfirmed', reason, pane, receipt, reference };
}

const output = await main().catch(error => failure(error, {}));
if (output !== undefined) {
  const line = typeof output === 'string' ? output : JSON.stringify(output);
  process.stdout.on('error', () => { process.exitCode = 1; });
  process.stderr.on('error', () => {});
  const delivered = await new Promise<boolean>(resolve =>
    process.stdout.write(line + '\n', error => resolve(!error)));
  if (delivered) for (const [receipt, retain] of consumed) acknowledge(receipt, retain);
}
