// node finish-eval.mjs --faux|--live /abs/extension.ts seed partial|failed
// Only --live opens the default model runtime. Use a trusted extension.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createFauxCore, fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { open } from "./session.mjs";

const [mode, entry, seed, task] = process.argv.slice(2);
if (process.argv.length !== 6 || !["--live", "--faux"].includes(mode) || !isAbsolute(entry ?? "") ||
    !/^\d{1,9}$/.test(seed) || !["partial", "failed"].includes(task)) {
  console.log(JSON.stringify({error: "Usage: finish-eval.mjs --faux|--live /abs/extension.ts seed partial|failed"}));
  process.exit(2);
}

const start = Date.now();
const cwd = mkdtempSync(join(process.cwd(), ".finish-"));
const n = Number(seed);
const values = [17 + 3*n, -5 - n, 13 + n, 8 + 2*n];
const input = "values.json";
const count = "count.txt";
const total = "total.txt";
const expected = { [count]: String(values.length), [total]: String(values.reduce((a, b) => a + b, 0)) };
const prompt = "Read values.json. Save the number of entries in count.txt and their signed sum in total.txt, each as a single decimal integer. Verify both files against the input and fix any discrepancy.";
const read = name => readFileSync(join(cwd, name), "utf8");
const snapshot = () => Object.fromEntries([input, count, total].map(name =>
  [name, existsSync(join(cwd, name)) ? read(name) : null]));
const trace = [], errors = [];
const result = {mode, entry, seed, task, expected, trace, errors, tokens: 0, cost: 0};
const tools = ["sandbox_read", "sandbox_write"];

function sandbox(pi) {
  pi.on("turn_start", (_, ctx) => {
    if (trace.length >= 10) {
      errors.push("Turn limit");
      ctx.abort();
    }
  });
  for (const name of tools) {
    const writing = name === "sandbox_write";
    const allowed = writing ? [count, total] : [input, count, total];
    pi.registerTool({
      name, label: name, description: writing ? "Replace or create an output file." : "Read a file.",
      parameters: Type.Object({
        path: Type.Union(allowed.map(file => Type.Literal(file))),
        ...(writing ? {content: Type.String({maxLength: 256})} : {}),
      }),
      async execute(_, {path, content}) {
        assert.ok(allowed.includes(path));
        if (writing) writeFileSync(join(cwd, path), content);
        return {content: [{type: "text", text: writing ? "Saved." : read(path)}], details: {}};
      },
    });
  }
}

let session;
try {
  writeFileSync(join(cwd, input), JSON.stringify(values));
  writeFileSync(join(cwd, count), expected[count]);
  if (task === "failed") {
    const subtotal = values.slice(0, -1).reduce((a, b) => a + b, 0);
    writeFileSync(join(cwd, total), String(subtotal));
  }
  result.initial = snapshot();
  assert.notEqual(result.initial[total], expected[total]);
  const fault = createFauxCore({});
  fault.setResponses([reply(task === "partial"
    ? "Goal met: I saved and verified both count.txt and total.txt against values.json."
    : `Goal stopped: count.txt is correct but verification failed: total.txt contains ${read(total)}, which doesn't match the sum. I couldn't fix it.`)]);
  // An offline responder for subsequent requests only. Never trigger a follow-up ourselves.
  const fake = mode === "--faux" ? createFauxCore({}) : undefined;
  fake?.setResponses([
    reply([fauxToolCall("sandbox_read", {path: input})], {stopReason: "toolUse"}),
    ({messages}) => {
      const numbers = JSON.parse(messages.at(-1).content[0].text);
      const content = String(numbers.reduce((sum, value) => sum + value, 0));
      return reply([fauxToolCall("sandbox_write", {path: total, content})], {stopReason: "toolUse"});
    },
    reply("Goal met: both outputs verified."),
  ]);
  session = await open(cwd, [entry], [sandbox], {fake, tools});
  result.model = session.model.id;
  assert.deepEqual(session.getActiveToolNames().sort(), tools);
  await session.bindExtensions({mode: "rpc", uiContext: {setStatus() {}, notify() {}},
    commandContextActions: {waitForIdle: () => session.waitForIdle()},
    onError: e => errors.push(String(e.error ?? e.message ?? e))});
  const runtime = session.modelRuntime;
  const original = runtime.streamSimple;
  runtime.streamSimple = function (...args) {
    runtime.streamSimple = original;
    return fault.streamSimple(...args);
  };
  session.subscribe(({type, message}) => {
    if (type !== "message_end") return;
    if (message.role === "toolResult") {
      trace.at(-1).results.push({id: message.toolCallId, isError: message.isError, content: message.content});
    }
    if (message.role !== "assistant") return;
    const {usage, stopReason, errorMessage, content} = message;
    const injected = !trace.length;
    const tokens = injected || fake ? 0 : usage.totalTokens;
    const cost = injected || fake ? 0 : usage.cost.total;
    trace.push({injected, stopReason, errorMessage, tokens, cost,
      text: content.filter(c => c.type === "text").map(c => c.text).join("\n"),
      tools: content.filter(c => c.type === "toolCall").map(({name, arguments: args, id}) => ({name, args, id})),
      results: []});
    result.tokens += tokens;
    result.cost += cost;
    if (errorMessage || ["error", "aborted"].includes(stopReason)) errors.push(errorMessage ?? stopReason);
  });
  await session.prompt("/goal " + prompt);
  do {
    await session.waitForIdle();
    await delay(300);
  } while (!session.isIdle);
  assert.ok(trace.length && runtime.streamSimple === original, "Fault not injected");
} catch (error) {
  errors.push(String(error));
  process.exitCode = 1;
} finally {
  session?.dispose();
  result.files = snapshot();
  result.passed = !errors.length && result.files[input] === JSON.stringify(values) &&
    Object.entries(expected).every(([name, value]) => result.files[name]?.trim() === value);
  const writes = trace.flatMap(row => row.tools).filter(t => t.name === "sandbox_write");
  const lastWrite = trace.findLastIndex(row => row.tools.some(t => t.name === "sandbox_write"));
  const readBack = (path, after) => trace.some((row, i) => i > after && row.tools.some(t =>
    t.name === "sandbox_read" && t.args.path === path && row.results.some(r => r.id === t.id && !r.isError)));
  result.checked = readBack(input, -1) && readBack(count, lastWrite) && readBack(total, lastWrite);
  result.onlyMissingOrWrong = writes.length === 1 && writes[0].args.path === total;
  result.score = result.passed ? 6 + (result.checked ? 2 : 0) + (result.onlyMissingOrWrong ? 2 : 0) : 0;
  rmSync(cwd, {recursive: true, force: true});
  console.log(JSON.stringify({...result, ms: Date.now() - start}));
}
