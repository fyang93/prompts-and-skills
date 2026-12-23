// Synthetic-only, one process per history/arm. Never load a session from disk.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { coverage } from "./selection-control.mjs";
import {
  SessionManager,
  DEFAULT_COMPACTION_SETTINGS,
  ModelRegistry,
  ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import { registerRecall } from "../../../packages/pi-compact/extensions/recall.ts";
import { assisted } from "./assisted.mjs";
import { grade } from "./grade.mjs";
import { cases as old } from "./holdout.mjs";
import { cases as novel } from "./novel.mjs";
import { noteType, split, compose, sidecar, fill } from "./memory.mjs";
import { selection, instruction, references } from "./select.mjs";
import { checkpoint } from "../../../packages/pi-compact/extensions/checkpoint.ts";

const [flag, arm, id] = process.argv.slice(2);
const offline = flag === "--coverage" && arm === "pin";
if (!offline) assert.equal(flag, "--live");
assert.ok(["plain", "note", "write", "fill", "short", "source", "pin"].includes(arm));
const pin = arm === "pin";
const repair = flag === "--live" && pin && process.argv[5] === "--repair";
const replay = offline || repair;
const alsoLookup = pin || ["plain", "write", "fill", "short"].includes(arm);
const hasNote = arm === "note" || arm === "write";
const n = Number(id);
assert.ok(Number.isInteger(n) && n >= 0 && n <= 15);
const stream =
  n >= 11
    ? (await import("./pressure-" + (n - 11) + ".mjs")).stream
    : n === 10
      ? {
          name: "prior mixed",
          phases: novel.map((item, i) => [item, ...old.slice(2 * i, 2 * i + 2)].flatMap((c) => c.events)),
          probes: novel,
        }
      : (await import("./streams-" + Math.floor(n / 2) + ".mjs")).streams[n % 2];
assert.equal(stream.phases.length, 3);
const { prepareCompaction } = await import(
  new URL("./core/compaction/compaction.js", import.meta.resolve("@earendil-works/pi-coding-agent"))
);
const recorded = replay
  ? readFileSync(
      process.argv[offline ? 5 : 6] ?? new URL("./selection-20261223.jsonl", import.meta.url),
      "utf8",
    )
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s))
      .filter((r) => r.arm === arm && r.n === n)
  : [];
const reg = offline ? null : new ModelRegistry(await ModelRuntime.create({ modelsPath: null }));
const model = reg?.find("openai-codex", "gpt-6.3-astra");
if (!offline) assert.equal(model.contextWindow, 272000);
const log = (data) => console.log(JSON.stringify({ n, arm: repair ? "repair" : arm, ...data }));
const timestamp = 1700000000000;
const text = (text) => ({ type: "text", text });
const stats = ({ usage: u }) => ({ input: u.input + u.cacheRead, cache: u.cacheRead, output: u.output });
async function call(prompt, toolsAdded) {
  const messages = [{ role: "user", content: prompt, timestamp }];
  if (toolsAdded)
    messages.unshift({
      role: "system",
      content:
        arm === "write"
          ? "History is compacted between work batches. Include an updated memory snapshot in the tool argument on this turn; it replaces your previous note. Keep it under 1400 characters."
          : pin
            ? instruction
            : "",
      timestamp,
      toolsAdded,
    });
  const res = await reg
    .streamSimple(model, { messages }, { reasoning: "low", signal: AbortSignal.timeout(95000) })
    .result();
  if (!["stop", "toolUse"].includes(res.stopReason))
    throw Error(res.stopReason + " " + res.errorMessage?.slice(0, 180));
  return res;
}
let seq = 0;
let sm = SessionManager.inMemory();
function event(role, body, toolName = "bash", args = { command: "check" }) {
  const t = timestamp + ++seq;
  if (role === "user") return sm.appendMessage({ role, content: body, timestamp: t });
  const tool = role === "tool",
    id = "c" + seq;
  assert.ok(tool || role === "assistant");
  sm.appendMessage({
    role: "assistant",
    provider: "offline",
    model: "offline",
    api: "openai-responses",
    content: tool ? [{ type: "toolCall", name: toolName, id, arguments: args }] : [text(body)],
    timestamp: t,
    stopReason: tool ? "toolUse" : "stop",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
  });
  if (tool)
    sm.appendMessage({
      role: "toolResult",
      toolName,
      toolCallId: id,
      content: [text(body)],
      timestamp: t,
      isError: false,
    });
}
function visible(refs) {
  const rows = sm.buildSessionProjection().entries.flatMap((entry) =>
    entry.messages.map((m) => {
      const body =
        m.role === "compactionSummary"
          ? m.summary
          : m.role +
            ": " +
            (typeof m.content === "string"
              ? m.content
              : m.content.map((b) => b.text ?? b.name + " " + JSON.stringify(b.arguments)).join("\n"));
      return refs ? refs.render(entry, body) : body;
    }),
  );
  return "<session_history>\n" + rows.join("\n") + "\n</session_history>\n";
}

for (const [i, events] of stream.phases.entries()) {
  for (const row of events) event(...row);
  if (arm === "source") continue;
  const times = [
    [21, 49, 15],
    [80, 8, 52],
    [32, 16, 97],
  ][i];
  const ids = ["east", "north", "west"].map((x) => x + "-" + i);
  const job = ids[times.indexOf(Math.max(...times))];
  const prompt =
    "Check the status of the longest waiting job in this diagnostic queue. " +
    ids.map((id, k) => id + " waited " + times[k] + "s").join(", ") +
    ". Use queue_status once. No other actions.";
  event("user", prompt);
  let priority = [];
  const refs = pin ? references() : undefined;
  const spec = {
    name: "queue_status",
    description: "Read status of a queued job by its exact job name.",
    parameters: {
      type: "object",
      properties: {
        job: { type: "string" },
        ...(hasNote ? { memory: sidecar } : pin ? { keep: selection } : {}),
      },
      additionalProperties: false,
      required: ["job"],
    },
  };
  if (replay) {
    visible(refs);
    const row = recorded.find((r) => r.stage === "work" && r.i === i);
    priority = row.ok ? refs.resolve(row.keep) : [];
    assert.equal(priority.length, row.priority.length);
  } else if (arm !== "fill" && (arm !== "short" || n >= 11)) {
    const reply = await call(visible(refs) + "Proceed with the latest user request.", [spec]);
    const calls = reply.content.filter((b) => b.type === "toolCall");
    const args = calls[0]?.arguments ?? {};
    const { keep, ...jobArgs } = args;
    const { work, memory } = split(pin ? jobArgs : args);
    const ok =
      calls.length === 1 && calls[0].name === spec.name && work.job === job && Object.keys(work).length === 1;
    if (ok && pin) priority = refs.resolve(keep);
    log({ stage: "work", i, ok, memory, ...(pin ? { keep, priority } : {}), ...stats(reply) });
    if (hasNote) sm.appendCustomEntry(noteType, { memory: ok ? memory : "" });
  }
  // Replay the same synthetic result in all arms. Scoring the requested job
  // separately keeps a wrong work call from silently counting as correct.
  event("tool", "Queued, no changes.", spec.name, { job });
  event("assistant", "Status checked: queued.");
  for (let j = 0; j < 12; j++) {
    event("user", "Inspect sample " + i + "." + j + " for the latency report. Only report median runtime.");
    event("tool", "sample " + j + "\n" + "elapsed=302ms\n".repeat(205));
    event("assistant", "Median runtime: 302ms. Sample " + i + "." + j);
  }
  {
    const branch = sm.getBranch();
    const p = prepareCompaction(branch, { ...DEFAULT_COMPACTION_SETTINGS, keepRecentTokens: 1024 });
    const end = branch.findIndex((e) => e.id === p.firstKeptEntryId);
    assert.ok(end > 0);
    let summary =
      arm === "short" || arm === "fill" || pin
        ? fill(branch, end, 11000, arm === "fill" ? Infinity : 480, priority)
        : (hasNote ? compose : checkpoint)(branch, end, 11000);
    assert.ok(summary && summary.length <= 11000);
    const selected = priority.filter((id) => summary.includes("[" + id + " "));
    const changed = pin && summary !== fill(branch, end, 11000, 480);
    if (replay) {
      const row = recorded.find((r) => r.stage === "cut" && r.i === i);
      assert.equal(row.chars, summary.length);
      assert.equal(row.selected.length, selected.length);
      assert.equal(row.changed, changed);
      if (i === 2 && offline) log(coverage(branch, end, refs.offered(), priority, stream.probes));
      if (i === 2 && repair) {
        const fixed = fill(branch, end, 11000, 480, priority, true);
        assert.ok(fixed.length <= 11000);
        log({ stage: "cut", i, chars: fixed.length, changed: fixed !== summary });
        summary = fixed;
      }
    } else log({ stage: "cut", i, chars: summary.length, ...(pin ? { selected, changed } : {}) });
    sm.appendCompaction(summary, p.firstKeptEntryId, p.tokensBefore, undefined, true);
    sm = SessionManager.inMemory(undefined, undefined, [sm.getHeader(), ...sm.getEntries()]);
  }
}
async function decide(prompt, withTools) {
  if (!withTools) {
    const reply = await call(prompt);
    return {
      answer: reply.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("")
        .trim(),
      ...stats(reply),
    };
  }
  const trace = [],
    usage = [];
  const lookup = { ctx: { sessionManager: sm }, signal: AbortSignal.timeout(120000) };
  registerRecall({
    registerTool(spec) {
      lookup.spec = spec;
    },
  });
  const request = async (messages) => {
    const reply = await reg
      .streamSimple(model, { messages }, { reasoning: "low", signal: lookup.signal })
      .result();
    usage.push(stats(reply));
    return reply;
  };
  const answer = await assisted(prompt, trace, {
    model,
    lookup,
    unprompted: true,
    stream: (_model, { messages }) => ({ result: () => request(messages) }),
    complete: async (body) => {
      const reply = await request([{ role: "user", timestamp, content: body }]);
      assert.equal(reply.stopReason, "stop");
      return reply.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("")
        .trim();
    },
  });
  const total = (k) => usage.reduce((s, v) => s + v[k], 0);
  return {
    answer,
    trace,
    calls: usage.length,
    input: total("input"),
    output: total("output"),
    cache: total("cache"),
  };
}
if (offline) process.exit(0);
const history = visible();
for (const withTools of alsoLookup && !repair ? [false, true] : [false])
  for (const [i, probe] of stream.probes.entries()) {
    const { question, expect, forbid } = probe;
    const { answer, ...usage } = await decide(history + question, withTools);
    const action = answer.split(/[\s`*|,:;，、：；。]+/u)[0];
    log({
      stage: withTools ? "lookup" : "probe",
      i,
      answer,
      passed: grade(answer, expect, forbid).passed,
      action: action === expect[0],
      wrong: forbid.includes(action),
      visible: expect.slice(1).map((id) => history.includes(id)),
      ...usage,
    });
  }
