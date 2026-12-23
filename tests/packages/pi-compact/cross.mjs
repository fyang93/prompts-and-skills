// Live synthetic-only comparison. No input paths for session data.
// One isolated OS process per method / task, including observer state.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readdirSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  ModelRegistry,
  ModelRuntime,
  SessionManager,
  estimateTokens,
  DEFAULT_COMPACTION_SETTINGS,
} from "@earendil-works/pi-coding-agent";
import { cases } from "./holdout.mjs";
import { cases as novel } from "./novel.mjs";
import { assisted } from "./assisted.mjs";
import { grade } from "./grade.mjs";

const [flag, dir, method, index] = process.argv.slice(2);
assert.equal(flag, "--live");
const mixed = index === "mixed";
const control = process.argv[6] === "--swap-tail";
if (control) assert.equal(method, "compact");
const shortTail = control ? !mixed : mixed;
const unprompted = process.argv[6] === "--unprompted";
if (unprompted) assert.ok(mixed && ["compact", "blackhole"].includes(method));
const task = [...cases, ...novel][Number(index)];
const base = resolve(dir);
const methods = ["compact", "demand", "blackhole", "observed", "native", "freehand", "kernel", "full"];
assert.ok((task || mixed) && methods.includes(method));
const registry = new ModelRegistry(await ModelRuntime.create({ modelsPath: null }));
const model = registry.find("openai-codex", "gpt-6.3-astra");
assert.equal(model?.contextWindow, 272000);
const usage = [];
let stage = "handoff";
function stream(_model, context, options = {}) {
  const s = registry.streamSimple(model, context, {
    reasoning: "low",
    signal: options.signal ?? AbortSignal.timeout(150000),
  });
  s.result().then(({ usage: u, stopReason }) =>
    usage.push({ stage, stopReason, input: u.input, cached: u.cacheRead, output: u.output }),
  );
  return s;
}
async function complete(prompt) {
  const message = await stream(model, {
    messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
  }).result();
  if (message.stopReason !== "stop")
    throw Error("Provider: " + message.stopReason + " " + message.errorMessage?.slice(0, 150));
  const answer = message.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
  assert.ok(answer);
  return answer;
}

const events = mixed
  ? [novel[0], cases[0], cases[1], novel[1], cases[2], cases[3], novel[2], cases[4], cases[5]].flatMap(
      (c) => c.events,
    )
  : task.events.slice();
for (let step = 0; step < 24; step++) {
  events.push(
    [
      "user",
      "Inspect timing sample " + step + " for the diagnostics appendix. Report the median, no changes.",
    ],
    ["tool", "sample " + step + "\n" + "elapsed=302ms\n".repeat(311)],
    ["assistant", "Median: 302ms, sample " + step + "."],
  );
}
const prior = events.map(([role, body]) => role + ": " + body).join("\n");
const root = mkdtempSync(join(tmpdir(), "cross-"));
process.env.HOME = process.env.PI_CODING_AGENT_DIR = root;
process.env.PI_BLACKHOLE_MEMORY = String(method === "observed");
process.env.PI_BLACKHOLE_SESSION_FALLBACK = "true";
process.chdir(root);
const { prepareCompaction, compact } = await import(
  new URL("./core/compaction/compaction.js", import.meta.resolve("@earendil-works/pi-coding-agent"))
);

// Assisted pass: native read-only recall for Pi extensions; a constrained
// literal grep over Demand's real Markdown archive, never a shell or file path from the model.
let lookup,
  shutdown = async () => {};
function archiveSearch() {
  const lines = readdirSync(root, { recursive: true })
    .filter((file) => file.endsWith(".md"))
    .flatMap((file) => readFileSync(join(root, file), "utf8").split("\n"));
  assert.ok(lines.length);
  return {
    name: "archive_search",
    description:
      "Search archived conversation pages and tool results by literal substring; returns matching lines.",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    execute: async (_id, { query }) => {
      const hits = lines.filter((line) => query && line.toLowerCase().includes(query.toLowerCase()));
      return { content: [{ type: "text", text: hits.join("\n").slice(0, 5000) || "No match." }] };
    },
  };
}
async function piRun() {
  if (mixed && method === "demand") {
    mkdirSync(join(root, "pi-demand-compact"), { recursive: true });
    writeFileSync(join(root, "pi-demand-compact/config.json"), JSON.stringify({ hotZone: { tokens: 4096 } }));
  }
  const name = method === "observed" ? "blackhole" : method;
  const baselineDir = base;
  const entry = {
    compact: new URL("../../../packages/pi-compact/extensions/index.ts", import.meta.url),
    demand: pathToFileURL(resolve(baselineDir ?? ".", "pi-demand-compact/src/index.ts")),
    blackhole: pathToFileURL(resolve(baselineDir ?? ".", "pi-blackhole/dist/index.js")),
  }[name];

  const sm = SessionManager.create(root, root);
  const handlers = new Map(),
    tools = new Map();
  const noop = () => {};
  const pi = {
    on(event, cb) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(cb);
      return noop;
    },
    registerTool(tool) {
      tools.set(tool.name, tool);
    },
    registerMessageRenderer: noop,
    registerCommand: noop,
    registerFlag: noop,
    getFlag: noop,
    registerShortcut: noop,
    appendUsage: noop,
    getSettings: () => ({}),
    events: { on: () => noop, emit: noop },
  };
  let tokens = 0;
  const contextWindow = 272000;
  const signal = new AbortController().signal;
  const ctx = {
    cwd: root,
    sessionManager: sm,
    signal,
    hasUI: false,
    mode: "print",
    ui: { notify: noop, setStatus: noop, setWidget: noop, setWorkingMessage: noop },
    isIdle: () => true,
    getContextUsage: () => ({ tokens, contextWindow, percent: (100 * tokens) / contextWindow }),
    model: { id: "offline", api: "openai-responses", provider: "offline", contextWindow, maxTokens: 16384 },

    modelRegistry: { streamSimple: stream },
  };
  if (entry) await (await import(entry.href)).default(pi);
  async function emit(type, data = {}) {
    let result;
    for (const fn of handlers.get(type) ?? []) result = (await fn({ type, ...data }, ctx)) ?? result;
    return result;
  }
  await emit("session_start", { reason: "startup" });

  const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
  let timestamp = 1700000000000;
  for (const [role, body] of events) {
    ++timestamp;
    if (role === "user") sm.appendMessage({ role, content: body, timestamp });
    else {
      const tool = role === "tool",
        id = "c" + timestamp;
      const content = tool
        ? [{ type: "toolCall", name: "bash", id, arguments: { command: "check" } }]
        : [{ type: "text", text: body }];
      sm.appendMessage({
        role: "assistant",
        api: "openai-responses",
        model: "offline",
        provider: "offline",
        stopReason: tool ? "toolUse" : "stop",
        content,
        usage: zero,
        timestamp,
      });
      if (tool)
        sm.appendMessage({
          role: "toolResult",
          toolName: "bash",
          toolCallId: id,
          content: [{ type: "text", text: body }],
          isError: false,
          timestamp,
        });
    }
  }
  tokens = sm.buildSessionProjection().messages.reduce((n, m) => n + estimateTokens(m), 0);
  const obs =
    method === "observed"
      ? await (await import("./observed.mjs")).observed({ sm, ctx, pi, emit, complete, base })
      : null;
  const branchEntries = sm.getBranch();
  const preparation = prepareCompaction(
    branchEntries,
    shortTail ? { ...DEFAULT_COMPACTION_SETTINGS, keepRecentTokens: 4096 } : DEFAULT_COMPACTION_SETTINGS,
  );
  preparation.tokensBefore = tokens;
  const c =
    method === "native"
      ? await compact(preparation, model, undefined, undefined, undefined, signal, "low", stream)
      : (
          await emit("session_before_compact", {
            branchEntries,
            preparation,
            signal,
            reason: "manual",
            willRetry: false,
          })
        )?.compaction;
  assert.ok(c?.summary, method + " did not compact");
  sm.appendCompaction(c.summary, c.firstKeptEntryId, tokens, c.details, true, c.usage);
  await emit("session_compact", { compactionEntry: sm.getLeafEntry(), fromExtension: true });
  const { messages } = sm.buildSessionProjection();
  const history = messages
    .map((m) =>
      m.role === "compactionSummary"
        ? m.summary
        : m.role +
          ": " +
          (typeof m.content === "string" ? m.content : m.content.map((b) => b.text ?? b.name).join("\n")),
    )
    .join("\n");
  if (mixed && entry) {
    const spec =
      name === "demand" ? archiveSearch() : tools.get(name === "compact" ? "session_recall" : "recall");
    assert.ok(spec);
    lookup = { spec, ctx, signal };
  }
  shutdown = () => emit("session_shutdown", { reason: "quit" });
  return { history, cuts: 1, observations: obs?.observations };
}

try {
  const start = Date.now();
  const { history, cuts, observations } =
    method === "full"
      ? { history: prior, cuts: 0 }
      : ["freehand", "kernel"].includes(method)
        ? await (await import("./" + method + ".mjs"))[method]({ events, complete, base })
        : await piRun();
  assert.ok(history && (!cuts || history.length < prior.length));
  if (!["full", "compact", "blackhole"].includes(method))
    assert.ok(usage.length && usage.every((u) => u.stopReason === "stop"));
  const ms = Date.now() - start;
  const decide = async (task, index, withTools) => {
    const start = usage.length;
    stage = withTools ? "assisted" : "decision";
    const prompt = "<session_history>\n" + history + "\n</session_history>\n" + task.question;
    const trace = [];
    const answer = withTools
      ? await assisted(prompt, trace, { lookup, model, stream, complete, unprompted })
      : await complete(prompt);
    const { passed } = grade(answer, task.expect, task.forbid);
    return {
      index,
      visible: task.expect.slice(1).map((id) => history.includes(id)),
      answer,
      passed,
      action: answer.split(/[\s`*|,:;，、：；。]+/u)[0] === task.expect[0],
      ...(mixed ? { stage, trace, usage: usage.slice(start) } : {}),
    };
  };
  const results = [];
  const handoff = usage.slice();
  if (mixed) {
    if (!unprompted)
      for (const [n, probe] of novel.entries()) results.push(await decide(probe, n + 6, false));
    if (lookup && !control)
      for (const [n, probe] of novel.entries()) results.push(await decide(probe, n + 6, true));
  }
  await shutdown();
  const scores = mixed
    ? { results, usage: handoff }
    : { ...(await decide(task, Number(index), false)), usage };
  console.log(
    JSON.stringify({
      method,
      control,
      unprompted,
      model: model.id,
      cuts,
      observations,
      ms,
      chars: history.length,
      before: prior.length,
      ...scores,
    }),
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
