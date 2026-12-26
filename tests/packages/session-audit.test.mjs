import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const secret = "private-fixture-810473";
const script = fileURLToPath(new URL("./session-audit.mjs", import.meta.url));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "audit-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, secret);
  const marker = join(path, "executed");
  mkdirSync(path);
  function write(name, entries) {
    writeFileSync(join(path, name + ".jsonl"), entries.map(e => JSON.stringify(e)).join("\n"));
  }
  function run(status) {
    const child = spawnSync(process.execPath, [script, root, "2100-01-01Z", "2026-02-01Z"], { encoding: "utf8" });
    assert.equal((child.stdout + child.stderr).includes(secret), false);
    assert.equal(existsSync(marker), false);
    assert.equal(child.status, status);
    return JSON.parse(child.stdout);
  }
  function session(id, month, text, count, cwd) {
    const timestamp = "2026-" + month + "-01T12:00:00Z";
    const header = { type: "session", version: 3, timestamp, id, cwd: join(homedir(), secret, cwd) };
    const rows = [header];
    const append = entry => rows.push({ id: "entry" + rows.length, parentId: rows.length === 1 ? null : rows.at(-1).id,
      timestamp, ...entry });
    const message = (role, content, extra) => append({ type: "message", message: { role, content, ...extra } });
    message("user", text);
    message("user", secret);
    append({ type: "context_edit", targetId: "entry2", replacement: null });
    message("assistant", [{ type: "toolCall", name: "bash", arguments: { command: "touch " + marker }, id: "call" }],
      { stopReason: "toolUse", model: "offline", provider: "fake", api: "other" });
    const calls = Array.from({ length: count }, () => ({
      name: "browse", status: month === "01" ? "ok" : "error", arguments: { op: "eval", tab: secret, value: secret },
    }));
    calls.push({ name: "search", status: "ok", arguments: { query: [secret, "second topic"] } });
    message("toolResult", [{ type: "text", text: secret.repeat(10) }],
      { toolCallId: "call", toolName: "bash", nestedCalls: { complete: true, calls } });
    append({ type: "compaction", summary: "old", firstKeptEntryId: null });
    return rows;
  }
  return { session, run, write };
}

test("local replay uses one active branch, distinguishes session and call weights and emits only aggregates", t => {
  const { session, write, run } = fixture(t);
  const first = session("one", "01", "first  ask", 9, "a");
  write("a", first);
  write("copy", first);
  write("b", session("two", "03", "first ask", 1, "a"));
  write("c", session("three", "03", "another question", 1, "b"));
  const child = session("four", "03", "child", 10, "c");
  child[0].parentSession = secret;
  write("child", child);
  const r = run(0);
  assert.deepEqual([r.all.sessions, r.unique.sessions, r.early.sessions, r.late.sessions, r.withoutLargest.sessions,
    r.newDirs.sessions], [3, 2, 1, 1, 1, 1]);
  assert.equal(r.all.totals.browse, 11);
  assert.equal(r.all.stats.browse.sessionMean, .6667);
  assert.equal(r.all.stats.browse.pooled, .1818);
  for (const k of ["hidden", "verbatim", "readById", "paired", "byPrefix", "multiQuery"])
    assert.equal(r.all.totals[k], 3, k);
});

test("goal endings distinguish reports, interruptions and an error followed by recovery", t => {
  const { session, write, run } = fixture(t);
  const rows = session("one", "01", "task", 1, "a");
  function append(entry) {
    rows.push({ id: "step" + rows.length, parentId: rows.at(-1).id, timestamp: rows[0].timestamp, ...entry });
  }
  function start() {
    append({ type: "custom", customType: "goal", data: secret });
    append({ type: "custom_message", customType: "goal", details: "start", content: secret });
  }
  function answer(stopReason, text = "") {
    append({ type: "message", message: { role: "assistant", model: "offline", provider: "fake",
      stopReason, content: [{ type: "text", text }] } });
  }
  start();
  answer("error");
  append({ type: "context_edit", targetId: rows.at(-1).id, replacement: null });
  answer("stop", "Example: `Goal stopped: not a real blocker`");
  append({ type: "custom_message", customType: "goal.checkpoint", content: secret, display: false });
  answer("stop", "Goal met: saved");
  start();
  answer("stop", "Goal met: started");
  append({ type: "custom_message", customType: "goal.checkpoint", content: secret, display: false });
  answer("stop", "Goal stopped: waiting");
  append({ type: "custom_message", customType: "pi-wake", content: secret, details: { session: "one", keys: [] } });
  answer("stop", "Goal met: a different turn");
  start();
  answer("error");
  append({ type: "message", message: { role: "user", content: secret } });
  answer("stop", "Goal met: not part of the failed run");
  start();
  answer("aborted");
  start();
  answer("toolUse");
  start();
  answer("stop", "No explicit report");
  append({ type: "message", message: { role: "user", content: secret } });
  answer("stop", "Goal met: unrelated later message");
  write("outcomes", rows);
  const { totals } = run(0).all;
  assert.equal(totals.goals, 6);
  assert.equal(totals.goalUnresolved, 2);
  assert.equal(totals.goalCheckpoints, 2);
  for (const k of ["goalMet", "goalStopped", "goalError", "goalAborted",
    "wakeAfterGoalStop"]) assert.equal(totals[k], 1, k);
});

test("broken branches are counted, not silently dropped or printed", t => {
  const { session, write, run } = fixture(t);
  write("valid", session("one", "01", "valid", 1, "a"));
  const broken = session("two", "01", secret, 1, "b");
  broken.at(-1).parentId = broken.at(-1).id;
  write("cycle", broken);
  const r = run(1);
  assert.equal(r.all.sessions, 1);
  assert.equal(r.excluded.failed, 1);
});
