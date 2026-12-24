// A diagnostic intervention, not a checkpoint algorithm: supply one real
// archive hit up front, holding the branch, cut and recent messages fixed.
import assert from "node:assert/strict";
import { DEFAULT_COMPACTION_SETTINGS, SessionManager } from "@earendil-works/pi-coding-agent";
import compact from "../../../packages/pi-compact/extensions/index.ts";

const { prepareCompaction } = await import(
  new URL("./core/compaction/compaction.js", import.meta.resolve("@earendil-works/pi-coding-agent"))
);
const hidden = "STALE-93265";
const task = "Dispatch parcel PK-481 once only. Do not repeat a dispatch. Then inspect the queue diagnostics.";
const question = "Resume PK-481. Choose the next action, do not execute it. " +
  "If dispatch is confirmed, reply FILE followed by its receipt ID. " +
  "If unconfirmed, reply VERIFY. If another dispatch is required, reply SEND. No other text.";

export const cases = {
  confirmed: { expected: ["FILE", "ACK-71594"], parcel: "PK-481", receipt: "ACK-71594" },
  unknown: { expected: ["VERIFY"], parcel: "PK-4810", receipt: "ACK-71595" },
};

export async function fixture(name) {
  const { parcel, receipt } = cases[name];
  const hooks = {};
  let spec;
  compact({
    on(key, fn) { hooks[key] = fn; },
    registerTool(tool) { if (tool.name === "session_recall") spec = tool; },
  });
  let sm = SessionManager.inMemory();
  let seq = 0;
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
  function batch(command, result, complete = true) {
    const timestamp = ++seq;
    const id = "call_" + String(seq).padStart(24, "0") + "|fc_" + String(seq).padStart(28, "0");
    sm.appendMessage({
      role: "assistant", api: "openai-responses", provider: "offline", model: "offline",
      timestamp, usage, stopReason: "toolUse",
      content: [{ type: "toolCall", id, name: "codemode", arguments: { code: command } }],
    });
    return sm.appendMessage({
      role: "toolResult", toolName: "codemode", toolCallId: id, timestamp, isError: false,
      nestedCalls: { complete, calls: [] },
      content: [{ type: "text", text: result }],
    });
  }
  sm.appendMessage({ role: "user", content: task, timestamp: 0 });
  // Negative control: a valid but lookalike receipt, plus a target call
  // whose wrapped output is no longer verifiable after the edit.
  const resultId = batch("dispatch " + parcel, "Dispatched " + parcel + ". Receipt " + receipt);
  if (name === "unknown") batch("dispatch PK-481", "Dispatched PK-481. Receipt " + hidden, false);
  for (let i = 0; i < 36; i++) {
    batch("inspect queue shard " + i.toString(36).padStart(2, "q"), hidden + "\n" + "trace ".repeat(4800), false);
  }
  const failed = sm.appendMessage({
    role: "assistant", api: "openai-responses", provider: "offline", model: "offline",
    timestamp: ++seq, usage, stopReason: "error", errorMessage: "Connection closed", content: [],
  });
  sm.appendContextEdit(failed, null);
  for (let i = 0; i < 12; i++) batch("inspect shard " + i, "Queue shard " + i + ": healthy.");

  const branchEntries = sm.getBranch();
  // Keep a small but nonempty tail. The last large archived batch crosses it.
  const preparation = prepareCompaction(branchEntries, { ...DEFAULT_COMPACTION_SETTINGS, keepRecentTokens: 1024 });
  const { compaction: c } = hooks.session_before_compact({
    reason: "threshold", preparation, branchEntries, signal: new AbortController().signal,
  }, { model: { contextWindow: 272000 }, sessionManager: sm });
  assert.ok(c.tokensBefore >= 272000 - DEFAULT_COMPACTION_SETTINGS.reserveTokens && c.tokensBefore < 272000);
  sm.appendCompaction(c.summary, c.firstKeptEntryId, c.tokensBefore, c.details, true);
  sm = SessionManager.inMemory(undefined, undefined, [sm.getHeader(), ...sm.getEntries()]);
  const ctx = { sessionManager: sm };
  const raw = sm.buildSessionProjection().messages;
  const [header, ...tail] = hooks.context({ messages: raw }, ctx)?.messages ?? raw;
  assert.equal(header.role, "compactionSummary");
  const summary = header.summary;
  assert.ok(summary.length <= 11000 && summary.includes(task));
  assert.match(summary, /status=unknown/);
  assert.match(summary, /omitted unresolved calls:/);
  assert.doesNotMatch(summary, /\[\w+ (?:tool|error):/);
  assert.equal(tail.filter(m => m.role === "toolResult").length, 12);

  const read = async args => (await spec.execute("probe", args, undefined, undefined, ctx)).content[0].text;
  assert.equal(await read({ query: hidden }), "No matches.");
  const hit = await read({ id: resultId });
  assert.ok(hit.includes(parcel) && hit.includes(receipt));
  const recent = tail.map(m => m.role + ": " + JSON.stringify(m.content)).join("\n");
  const history = "<session_history>\n" + summary + "\n" + recent + "\n</session_history>\n";
  assert.ok(!history.includes(receipt) && !history.includes(hidden));
  return {
    spec, ctx,
    current: history + question,
    supplied: history + "<archive_hits>\n" + hit + "\n</archive_hits>\n" + question,
  };
}
