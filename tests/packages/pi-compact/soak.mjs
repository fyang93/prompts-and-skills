// From packages/: node --import tsx ../tests/packages/pi-compact/soak.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cwd = mkdtempSync(join(tmpdir(), "pi-compact-soak-"));
process.env.HOME = process.env.PI_CODING_AGENT_DIR = cwd;
process.env.PI_OFFLINE = "1";
globalThis.fetch = () => { throw Error("Network disabled during soak"); };

try {
  const { SessionManager } = await import("@earendil-works/pi-coding-agent");
  const { DEFAULT_COMPACTION_SETTINGS: settings, estimateTokens, prepareCompaction, shouldCompact } =
    await import(new URL("./core/compaction/compaction.js", import.meta.resolve("@earendil-works/pi-coding-agent")));
  const { default: register } = await import("../../../packages/pi-compact/extensions/index.ts");
  let beforeCompact, refresh;
  register({
    on(name, handler) {
      if (name === "session_before_compact") beforeCompact = handler;
      if (name === "context") refresh = handler;
    },
    registerTool() {},
  });
  assert.equal(typeof beforeCompact, "function");

  const contextWindow = 272_000;
  const model = { id: "offline", provider: "offline", api: "openai-responses", contextWindow };
  const signal = new AbortController().signal;
  const cuts = [];
  let sm = SessionManager.inMemory(cwd);
  const sessionId = sm.getSessionId();
  let fresh = 0, live = 0, batches = 0, calls = 0, lastCut = 0;

  function append(message) {
    sm.appendMessage({ ...message, timestamp: Date.now() });
    const tokens = estimateTokens(message);
    fresh += tokens;
    live += tokens;
  }

  // Reuse immutable payloads across shards. Each shard has the same batch phases
  // and fixed-width paths; no new user turn resets the running task.
  const source = "const row = decode(record); if (row.valid) index.set(row.key, row.value);\n".repeat(490);
  const trace = "worker=4 partition=07 retry=1 offset=4096 checkpoint restored\n".repeat(360);
  const tests = "PASS replay after restart: expected and observed offsets match\n".repeat(610);
  const diff = "- cursor = lastSeen;\n+ cursor = lastCommitted;\n".repeat(230);
  const reader = id => `src/shard-${id}.ts`;
  const readSource = id => ["read", { path: reader(id) }, source];
  const readFixture = id => ["read", { path: `fixtures/${id}.patch` }, diff];
  const inspectTrace = id => ["bash", { command: `rg offset logs/${id}.log` }, trace];
  const runTests = id => ["bash", { command: `npm test -- ${id}` }, tests];
  const inspectPatch = id => ["bash", { command: `git diff -- ${reader(id)}` }, diff];
  const fixCursor = id => ["edit", { path: reader(id),
    edits: [{ oldText: "cursor = lastSeen", newText: "cursor = lastCommitted" }] }, "Successfully replaced text."];
  const phases = [
    ["Inspect the shard reader and restart trace.", readSource, inspectTrace],
    ["Check the cursor update against the fixture.", readSource, readFixture, inspectTrace],
    ["Use the committed offset when resuming.", fixCursor],
    ["Run the shard regression suite.", runTests],
    ["Compare replay output and inspect the patch.", inspectTrace, inspectPatch],
    ["Verify the final shard state.", readSource, runTests],
  ];
  // Zero provider usage makes Pi estimate the entire projected conversation.
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

  function batch(phase) {
    const shard = String(Math.floor(batches / phases.length)).padStart(5, "0");
    const [plan, ...jobs] = phases[phase];
    const results = jobs.map(job => job(shard));
    const tools = results.map(([name, args]) => ({
      type: "toolCall", name, id: `call_${++calls}`, arguments: args,
    }));
    append({ role: "assistant", api: model.api, provider: model.provider, model: model.id, usage,
      stopReason: "toolUse", content: [{ type: "text", text: `Shard ${shard}: ${plan}` }, ...tools] });
    tools.forEach(({ id, name }, i) => append({ role: "toolResult", toolCallId: id, toolName: name,
      isError: false, content: [{ type: "text", text: results[i][2] }] }));
    batches++;
  }

  function checkProjection() {
    const { messages } = sm.buildSessionProjection();
    const pending = new Map(), seen = new Set();
    let tokens = 0;
    for (const m of messages) {
      tokens += estimateTokens(m);
      if (m.role === "toolResult") {
        assert.ok(pending.has(m.toolCallId), "Orphan or duplicate result");
        assert.equal(pending.get(m.toolCallId), m.toolName);
        pending.delete(m.toolCallId);
      } else {
        assert.equal(pending.size, 0, "Interrupted tool batch");
        if (m.role !== "assistant") continue;
        for (const block of m.content) {
          if (block.type !== "toolCall") continue;
          assert.ok(!seen.has(block.id), "Duplicate call");
          seen.add(block.id);
          pending.set(block.id, block.name);
        }
      }
    }
    assert.equal(pending.size, 0, "Missing tool result");
    assert.ok(seen.size > 0, "No retained calls");
    return tokens;
  }

  append({ role: "user", content: "Fix restart handling across all generated shard readers. Check each replay fixture and run its regression suite." });
  const target = 120;
  while (cuts.length < target) {
    assert.ok(batches < 5000, "Threshold compaction stalled");
    const phase = batches % phases.length;
    batch(phase);
    if (!shouldCompact(live, contextWindow, settings)) continue;

    const before = checkProjection();
    assert.equal(before, live);
    const branchEntries = sm.getBranch();
    const preparation = prepareCompaction(branchEntries, settings);
    assert.ok(preparation, "Pi could not prepare a threshold cut");
    assert.equal(preparation.tokensBefore, before);
    const event = { type: "session_before_compact", reason: "threshold", willRetry: false, signal, branchEntries, preparation };
    const ctx = { cwd, sessionManager: sm, model, signal, hasUI: false };
    const start = performance.now();
    const result = await beforeCompact(event, ctx);
    const ms = performance.now() - start;
    assert.ok(result?.compaction && !result.cancel, "Threshold cut skipped");
    const c = result.compaction;
    assert.equal(c.tokensBefore, before);
    assert.ok(typeof c.summary === "string" && c.summary.length > 0 && c.summary.length <= 11_000);
    const index = branchEntries.findIndex(e => e.id === c.firstKeptEntryId);
    assert.ok(index > lastCut, "Cut did not advance");
    lastCut = index;
    sm.appendCompaction(c.summary, c.firstKeptEntryId, c.tokensBefore, c.details, true, c.usage);
    live = checkProjection();
    assert.ok(live < before && live < contextWindow * 0.2, `Cut ${cuts.length + 1}: ${before} -> ${live}`);

    if (cuts.length === target / 2) {
      const leaf = sm.getLeafId();
      sm = SessionManager.inMemory(cwd, undefined, [sm.getHeader(), ...sm.getEntries()]);
      assert.equal(sm.getSessionId(), sessionId);
      assert.equal(sm.getLeafId(), leaf);
      assert.equal(checkProjection(), live);
    }
    const { messages } = sm.buildSessionProjection();
    const verifyStart = performance.now();
    const dispatched = refresh({ messages }, {sessionManager:sm})?.messages ?? messages;
    const verifyMs = performance.now() - verifyStart;
    assert.equal(dispatched[0].summary,c.summary);
    cuts.push({phase,before,after:live,chars:c.summary.length,ms,verifyMs});
  }
  assert.ok(fresh >= 10_000_000);
  assert.equal(sm.getBranch().filter(e => e.type === "compaction").length, cuts.length);

  // Match the terminating batch (and hence the preceding workload) one-to-one.
  const early = [], late = [];
  for (const phase of phases.keys()) {
    const first = cuts.slice(0, 40).filter(c => c.phase === phase);
    const last = cuts.slice(-40).filter(c => c.phase === phase);
    const n = Math.min(first.length, last.length);
    early.push(...first.slice(0, n).map(c => c.after));
    late.push(...last.slice(last.length - n).map(c => c.after));
  }
  assert.ok(early.length >= 20, "Insufficient comparable cuts");
  const sorted = xs => xs.toSorted((a, b) => a - b);
  function median(xs) {
    const a = sorted(xs);
    return (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2;
  }
  const earlyMedian = median(cuts.slice(0,20).map(c=>c.after));
  const lateMedian = median(cuts.slice(-20).map(c=>c.after));
  assert.ok(median(late) <= median(early)*1.25, "Matched-batch context drift");
  const p95 = key => sorted(cuts.map(c => c[key]))[Math.ceil(cuts.length * 0.95) - 1];
  console.log(JSON.stringify({
    cuts: cuts.length, reloadAt: target / 2, batches, calls, freshTokens: fresh,
    maxBefore: Math.max(...cuts.map(c => c.before)),
    minBefore: Math.min(...cuts.map(c => c.before)), maxAfter: Math.max(...cuts.map(c => c.after)),
    maxSummaryChars: Math.max(...cuts.map(c => c.chars)), matched: early.length, earlyMedian, lateMedian,
    hookP95Ms: +p95("ms").toFixed(3), firstContextP95Ms: +p95("verifyMs").toFixed(3),
  }));
  assert.ok(lateMedian <= earlyMedian * 1.25, "Post-cut context drift");
  assert.ok(Math.max(p95("ms"),p95("verifyMs")) < 100, "Hook p95 exceeded budget");
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
