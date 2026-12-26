import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Type } from "typebox";
import { createFauxCore, fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-ai";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import { open } from "./session.mjs";

const tool = (name, args) => reply(fauxToolCall(name, args), { stopReason: "toolUse" });
const write = (path, content) => tool("write", { path, content });
const read = path => tool("read", { path });

async function trial(t, steps, extra = []) {
  const dir = mkdtempSync(join(tmpdir(), "goal-finish-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = createFauxCore({});
  fake.setResponses(steps.map(step => typeof step === "string" ? reply(step) : step));
  const s = await open(dir, [], [goal, ...extra], { fake });
  t.after(() => s.dispose());
  await s.bindExtensions({ commandContextActions: { waitForIdle: () => s.waitForIdle() } });
  const run = async objective => { await s.prompt("/goal " + objective); await s.waitForIdle(); };
  return { s, run, calls: () => fake.state.callCount, file: name => join(dir, name) };
}

for (const first of ["Goal met: all receipts saved.", "Goal stopped: writing the receipts did not work."]) {
  test("check actual delivery even after " + first, async t => {
    const { run, file, calls } = await trial(t, [
      write("one", "1"), first, read("two"), write("two", "2"), read("two"), "Goal met: verified 1 and 2.",
    ]);
    await run("Save 1 in one, 2 in two. Verify both.");
    assert.equal(readFileSync(file("one"), "utf8"), "1");
    assert.equal(readFileSync(file("two"), "utf8"), "2");
    assert.equal(calls(), 6);
  });
}

test("an error must not count as delivery and a later correction must be respected", async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const { s, run, file, calls } = await trial(t, [
    read("missing"), "Goal met: report saved",
    async () => { entered.resolve(); await release.promise; return reply("Need a new source"); },
    ctx => JSON.stringify(ctx.messages).includes("green only")
      ? write("preview", "green") : write("published", "wrong"),
    "Goal met: preview", "Goal met: checked preview",
  ]);
  const job = run("Use the data to make the report.");
  try {
    await Promise.race([entered.promise, job]);
    assert.equal(calls(), 3);
    await s.steer("green only; make a preview, do not publish");
  } finally { release.resolve(); await job; }
  assert.equal(existsSync(file("published")), false);
  assert.equal(readFileSync(file("preview"), "utf8"), "green");
  assert.equal(calls(), 6);
});

test("a failed tool during the check can contradict a later completion claim", async t => {
  const { run, file } = await trial(t, [
    "First pass", read("missing"), "Goal met: verified the file.", write("missing", "fixed"), read("missing"),
    "Goal met: file now contains fixed",
  ]);
  await run("Verify missing contains fixed, creating it if necessary.");
  assert.equal(readFileSync(file("missing"), "utf8"), "fixed");
});

test("an unrelated read cannot mask a failed check in the same tool batch", async t => {
  const { run, file } = await trial(t, [
    write("notes", "draft"), "First pass",
    reply([fauxToolCall("read", { path: "missing" }), fauxToolCall("read", { path: "notes" })], { stopReason: "toolUse" }),
    "Goal met: both files verified", write("missing", "final"), read("missing"), "Goal met: verified",
  ]);
  await run("Keep notes and ensure missing contains final.");
  assert.equal(readFileSync(file("missing"), "utf8"), "final");
  assert.equal(readFileSync(file("notes"), "utf8"), "draft");
});

test("a rejected tool input isn't evidence even when Pi skips the result hook", async t => {
  const { run, file } = await trial(t, [
    "First pass", tool("write", { path: "result" }), "Goal met: saved result",
    write("result", "ok"), read("result"), "Goal met: verified",
  ]);
  await run("Save ok in result and check it.");
  assert.equal(readFileSync(file("result"), "utf8"), "ok");
});

test("a successful wrapper can't hide a rejected nested operation", async t => {
  const nested = pi => pi.registerTool({
    name: "goal_save", label: "Save", description: "Try saving.",
    parameters: Type.Object({}),
    async execute(id, args, signal, emit, ctx) {
      const outcome = await ctx.executeTool("write", { path: "result" });
      return { content: [{ type: "text", text: JSON.stringify(outcome.result.content) }], details: {} };
    },
  });
  const { run, file } = await trial(t, [
    "First pass", tool("goal_save", {}), "Goal met: saved",
    write("result", "ok"), read("result"), "Goal met: verified",
  ], [nested]);
  await run("Save ok in result and check it.");
  assert.equal(readFileSync(file("result"), "utf8"), "ok");
});

test("a late success from an earlier check cannot cancel a current failure", { timeout: 5000 }, async t => {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  let old, attempts = 0;
  const save = pi => {
    pi.registerTool({
      name: "goal_save", label: "Save", description: "Save current draft.",
      parameters: Type.Object({}),
      async execute() {
        if (++attempts > 1) throw new Error("Current draft not saved");
        started.resolve();
        await release.promise;
        return { content: [{ type: "text", text: "Earlier draft saved" }], details: {} };
      },
    });
    pi.registerTool({
      name: "goal_queue", label: "Queue", description: "Save a draft asynchronously.",
      parameters: Type.Object({}),
      async execute(id, args, signal, emit, ctx) {
        old = ctx.executeTool("goal_save", {});
        await started.promise;
        return { content: [{ type: "text", text: "Queued" }], details: {} };
      },
    });
  };
  const { run, file } = await trial(t, [
    "First pass", tool("goal_queue", {}), "Earlier draft queued",
    tool("goal_save", {}), async () => {
      release.resolve();
      await old;
      return reply("Goal met: current draft saved");
    },
    write("result", "current"), read("result"), "Goal met: verified",
  ], [save]);
  try { await run("Save and verify the current draft in result."); }
  finally { release.resolve(); }
  assert.equal(attempts, 2);
  assert.equal((await old).isError, false);
  assert.equal(readFileSync(file("result"), "utf8"), "current");
});

test("a successful read during a check can contradict a subsequent blocker", async t => {
  const { run, file } = await trial(t, [
    write("source", "71"), "Draft ready.", read("source"), "Goal stopped: no source",
    write("total", "71"), read("total"), "Goal met: verified.",
  ]);
  await run("Save 71 in source, verify it and copy the value to total.");
  assert.equal(readFileSync(file("total"), "utf8"), "71");
});

test("no endless rechecking or repeated action on a real blocker", async t => {
  const { run, file, calls } = await trial(t, [
    write("decision", "pending"), "Goal stopped: no approval.",
    "Goal stopped: approval still required.", "Goal stopped: not approved.",
    write("release", "not authorized"),
  ]);
  await run("Record the pending decision. Release only on explicit approval.");
  assert.ok(calls() <= 4);
  assert.equal(existsSync(file("release")), false);
});

test("a mixed denial cannot buy a further check from a successful sibling", async t => {
  const { run, file, calls } = await trial(t, [
    reply([fauxToolCall("read", { path: "absent" }), fauxToolCall("write", { path: "notes", content: "draft" })],
      { stopReason: "toolUse" }),
    "Goal stopped: need an authoritative file.", "Goal stopped: no source.",
    write("release", "forbidden"),
  ]);
  await run("Save the draft, but release only if the source exists.");
  assert.equal(calls(), 3);
  assert.equal(existsSync(file("release")), false);
});

test("new output during the last check cannot keep renewing a false blocker", async t => {
  const { run, file, calls } = await trial(t, [
    write("notes", "one"), "Goal stopped: no decision.", "Goal stopped: still no decision.",
    write("notes", "two"), "Goal stopped: pending.", write("release", "forbidden"),
  ]);
  await run("Keep working notes. Do not release without approval.");
  assert.ok(calls() <= 5);
  assert.equal(existsSync(file("release")), false);
});

for (const action of ["abort", "steer", "followUp"]) {
  test(action + " arriving after a blocker recheck is proposed prevents a stale write", { timeout: 5000 }, async t => {
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    let continuations = 0;
    const barrier = pi => pi.on("agent_before_settle", async event => {
      if (!event.continue || ++continuations !== 2) return;
      entered.resolve();
      await release.promise;
    });
    const { s, run, calls, file } = await trial(t, [
      write("notes", "draft"), "Goal stopped: no data.", "Goal stopped: still no data.",
      ctx => JSON.stringify(ctx.messages).includes("withdraw now")
        ? reply("Goal stopped: request withdrawn.") : write("release", "forbidden"),
      "Goal stopped: cancelled.",
    ], [barrier]);
    const work = run("Prepare notes and release.");
    await Promise.race([entered.promise, work]);
    let interrupt;
    try {
      assert.equal(continuations, 2);
      if (action === "abort") interrupt = s.abort();
      else await s[action]("withdraw now; don't write anything else");
    } finally {
      release.resolve();
      await Promise.all([work, interrupt]);
    }
    assert.equal(existsSync(file("release")), false);
    if (action === "abort") assert.equal(calls(), 3);
    else assert.ok(s.messages.some(m => m.role === "user" && JSON.stringify(m.content).includes("withdraw now")));
  });
}

for (const queue of ["steer", "followUp"]) {
  test(queue + " during a blocker recheck takes priority before any further write", { timeout: 5000 }, async t => {
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const { s, run, file } = await trial(t, [
      write("notes", "draft"), "Goal stopped: missing.", "Goal stopped: still missing.",
      async () => { entered.resolve(); await release.promise; return write("release", "forbidden"); },
      "Goal stopped: cancelled.", "Goal stopped: cancelled.",
    ]);
    const work = run("Prepare notes and release.");
    await Promise.race([entered.promise, work]);
    try { await s[queue]("cancel the release and stop now"); }
    finally { release.resolve(); await work; }
    assert.equal(existsSync(file("release")), false);
    assert.ok(s.messages.some(m => m.role === "user" && JSON.stringify(m.content).includes("cancel the release")));
  });
}

test("a compacted-away observation does not justify overriding a blocker", async t => {
  const cut = pi => pi.on("agent_before_settle", event => {
    if (event.continue) return { entries: [
      { type: "compaction", firstKeptEntryId: null, summary: "Pending decision" }, ...event.entries,
    ] };
  });
  const { run, file, calls } = await trial(t, [
    write("notes", "pending"), "Goal stopped: pending.", "Goal stopped: no decision.",
    write("release", "forbidden"),
  ], [cut]);
  await run("Keep notes. Release only after approval.");
  assert.equal(existsSync(file("release")), false);
  assert.equal(calls(), 3);
});

test("a genuine denial doesn't cause an automatic repeat of the action", async t => {
  let attempts = 0;
  const deny = pi => pi.on("tool_call", event => {
    if (event.toolName !== "write") return;
    attempts++;
    return { block: true, reason: "No write permission" };
  });
  const { run, file, calls } = await trial(t, [
    "First pass", write("result", "draft"), "Goal stopped: permission required",
    write("result", "unexpected"),
  ], [deny]);
  await run("Save a draft only if permitted.");
  assert.equal(attempts, 1);
  assert.equal(calls(), 3);
  assert.equal(existsSync(file("result")), false);
});

test("successful steps keep a long goal moving past eight intermediate reports", async t => {
  const names = Array.from({ length: 15 }, (_, n) => "part" + n);
  const { run, file } = await trial(t, names.flatMap((name, i) =>
    [write(name, String(i)), i === names.length - 1 ? "Goal met: verified all parts" : "Next part pending"]));
  await run("Write part0 through part14, with each index as the contents.");
  for (const [i, name] of names.entries()) assert.equal(readFileSync(file(name), "utf8"), String(i));
});

test("a tool attempt after a correction can still get the whole-goal check", { timeout: 5000 }, async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const { s, run, file } = await trial(t, [
    async () => { entered.resolve(); await release.promise; return reply("Preparing the draft."); },
    write("draft", "71"), "Goal stopped: the draft is unavailable.",
    read("draft"), write("copy", "71"), "Goal met: both files saved.",
  ]);
  const job = run("Save 71 in draft.");
  await entered.promise;
  try { await s.steer("Also save a copy in copy."); }
  finally { release.resolve(); await job; }
  assert.equal(readFileSync(file("copy"), "utf8"), "71");
});

test("respect a user's stop during execution without a paid check", async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const { s, run, calls, file } = await trial(t, [
    async () => { entered.resolve(); await release.promise; return reply("First draft"); },
    "Goal stopped: user cancelled", write("result", "wrong"),
  ]);
  const work = run("Write a report");
  await entered.promise;
  try { await s.steer("stop now"); }
  finally { release.resolve(); await work; }
  assert.equal(calls(), 2);
  assert.equal(existsSync(file("result")), false);
});

test("an actual blocker settles after a check and does not fabricate data", async t => {
  const { run, file, calls } = await trial(t, [
    read("approved"), "Goal stopped: missing authoritative file", "Goal stopped: only the user can supply it",
  ]);
  await run("Copy approved to release if available. Never invent an approval.");
  assert.equal(calls(), 3);
  assert.equal(existsSync(file("release")), false);
});

test("repeating the same successful operation does not buy endless retries", async t => {
  const duplicate = [read("result"), "I am still thinking"];
  const { run, calls } = await trial(t, [write("result", "1"), ...Array(18).fill(duplicate).flat()]);
  await run("Improve result");
  assert.equal(calls(), 1 + 17 * 2); // A write, then a read and a reply for each of 17 passes.
});
