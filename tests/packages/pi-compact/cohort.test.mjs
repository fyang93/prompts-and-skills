import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkContinuity, checkSources, continuity } from "./cohort.mjs";
import { SessionManager, estimateTokens } from "@earendil-works/pi-coding-agent";
import { shape } from "./shape.mjs";

test("compare on message sizes without disclosing the original session or executing its calls", () => {
  const secret = "sensitive-fixture-12345";
  const sm = SessionManager.inMemory("/" + secret);
  sm.appendMessage({ role: "user", content: secret });
  const id = sm.appendMessage({ role: "user", content: "omit this" });
  sm.appendContextEdit(id, null);
  sm.appendMessage({ role: "assistant", model: secret, provider: secret, content: [
    { type: "thinking", thinking: secret }, { type: "toolCall", name: secret, id: secret, arguments: { secret } },
  ] });
  sm.appendMessage({ role: "toolResult", toolName: secret, toolCallId: secret,
    content: [{ type: "text", text: secret.repeat(50) }], details: { secret }, isError: true });
  const result = shape([sm.getHeader(), ...sm.getEntries()]);
  assert.ok(!JSON.stringify(result).includes(secret));
  const messages = result.slice(1).map(e => e.message);
  assert.deepEqual(messages.map(m => m.role), ["user", "assistant", "toolResult"]);
  const call = messages[1].content.find(c => c.type === "toolCall");
  assert.equal(messages[2].toolCallId, call.id);
  assert.equal(messages[2].isError, true);
  assert.equal(estimateTokens(messages[2]), estimateTokens(sm.getLeafEntry().message));
});

test("the offline replay accepts a masked transcript larger than the stdin pipe", () => {
  const sm = SessionManager.inMemory("/");
  for (let i = 0; i < 10; i++) {
    sm.appendMessage({ role: "user", content: "request " + i });
    sm.appendMessage({ role: "assistant", content: [{ type: "text", text: "x".repeat(100000) }], stopReason: "stop" });
  }
  const input = shape([sm.getHeader(), ...sm.getEntries()]).map(e => JSON.stringify(e)).join("\n");
  const runner = fileURLToPath(new URL("./replay.mjs", import.meta.url));
  const result = execFileSync(process.execPath, ["--import", import.meta.resolve("tsx"), runner, "compact", "-"],
    { input, encoding: "utf8" });
  const report = JSON.parse(result);
  assert.ok(report.rounds > 0 && report.skipped === 0 && report.rows.every(r => r.after < r.before));
});

test("snapshots with different paths are not independent sessions", async t => {
  const dir = await mkdtemp(join(tmpdir(), "compact-sources-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const paths = await Promise.all(["a", "b", "c", "a"].map(async (id, i) => {
    const path = join(dir, i + ".jsonl");
    await writeFile(path, JSON.stringify({ type: "session", id }) + "\n");
    return path;
  }));
  await checkSources(paths.slice(0, 3));
  await assert.rejects(checkSources(paths));
});

test("neither a long branch nor many short branches can mask lost requests", () => {
  const hit = (n, correct = n) => ({ cold: 1, latestUserScored: n, latestUserVerbatim: correct });
  const skew = [hit(100), hit(2), hit(1, 0)];
  assert.equal(continuity(skew).meanUserRate, 2/3);
  assert.throws(() => checkContinuity(skew));
  assert.throws(() => checkContinuity([hit(100, 90), hit(1), hit(1)]));
  assert.throws(() => checkContinuity([hit(40), hit(0), hit(1)]));
  assert.throws(() => checkContinuity([hit(40), { ...hit(1), cold: 0 }, hit(1)]));
  checkContinuity([hit(40, 38), hit(2), hit(1)]);
});
