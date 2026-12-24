import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFauxCore, fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-ai";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import { open } from "./session.mjs";

async function fixture(t, responses, observer, manager) {
  const cwd = mkdtempSync(join(tmpdir(), "pi-goal-"));
  const fake = createFauxCore({});
  const calls = [];
  fake.setResponses(responses.map(response => async (context, options) => {
    calls.push(JSON.stringify(context.messages));
    return typeof response === "function" ? response(options) : reply(response);
  }));
  const session = await open(cwd, [], observer ? [goal, observer] : [goal], { manager, fake });
  t.after(() => {
    session.dispose();
    rmSync(cwd, { recursive: true });
    assert.equal(fake.state.callCount, calls.length, "unexpected extra requests");
  });
  async function send(text) {
    await session.prompt(text);
    await session.waitForIdle();
  }
  return { session, calls, send };
}

test("ordinary prompts unaffected; continue a partial answer and settle on evidence", async t => {
  const { send, calls } = await fixture(t, ["Hi", "First step", "Goal met: tests pass", "Bye"]);
  await send("hello");
  await send("/goal finish GOAL.md");
  await send("bye");
  assert.equal(calls.length, 4);
  assert.doesNotMatch(calls[0], /Goal met:/);
  assert.match(calls[1], /finish GOAL.md/);
  assert.match(calls[2], /Goal checkpoint/);
  assert.doesNotMatch(calls[3], /Goal stopped:/);
});

test("starting and resuming both display [goal] without repeating the objective", async t => {
  const { session, send, calls } = await fixture(t, ["Goal stopped: pending", "Goal met: done"]);
  await send("/goal run checks");
  await send("/goal resume");
  const visible = session.messages.filter(m => m.role === "custom" && m.display);
  assert.deepEqual(visible.map(m => m.customType), ["goal", "goal"]);
  assert.equal(calls[1].match(/run checks/g)?.length, 1);
});

test("blockers, provider errors and no progress terminate without polling", async t => {
  const { send, calls } = await fixture(t, [
    "Cannot proceed. Goal stopped: missing credentials",
    () => reply("", { stopReason: "error", errorMessage: "offline" }),
    "Planning", "Still planning",
  ]);
  await send("/goal upload");
  assert.equal(calls.length, 1);
  await send("/goal retry upload");
  assert.equal(calls.length, 2);
  await send("/goal explore");
  assert.equal(calls.length, 4);
});

for (const boundary of [false, true]) {
  test("Esc " + (boundary ? "after a continuation proposal" : "while streaming") + " cannot restart on ordinary input", async t => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    async function hold() {
      entered.resolve();
      await release.promise;
      return reply("unfinished");
    }
    const { session, calls, send } = await fixture(t, [boundary ? "unfinished" : hold, "ordinary answer"],
      pi => {
        pi.on("agent_before_settle", async event => {
          if (boundary && event.continue) await hold();
        });
      });
    const active = send("/goal old task");
    await entered.promise;
    session.clearQueue();
    const stopped = session.abort();
    release.resolve();
    await Promise.all([active, stopped]);
    assert.equal(calls.length, 1);
    await send("new question");
    assert.equal(calls.length, 2);
    assert.doesNotMatch(calls[1], /Goal stopped:/);
  });
}

test("steering survives an intervening full compaction and explicit resume", async t => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { session, send, calls } = await fixture(t, [
    async () => { entered.resolve(); await release.promise; return reply("original"); },
    "partial", "Goal met: green only", "Goal met: green only",
  ], pi => {
    pi.on("agent_before_settle", event => {
      if (!event.continue) return;
      return { entries: [{ type: "compaction", firstKeptEntryId: null, summary: "brief" }, ...event.entries] };
    });
  });
  const active = send("/goal paint blue");
  await entered.promise;
  await session.steer("green instead");
  release.resolve();
  await active;
  assert.match(calls[2], /brief/);
  assert.match(calls[2], /paint blue.*green instead/);
  await send("/goal resume");
  assert.match(calls[3], /paint blue.*green instead/);
});

test("branch, restart, clearing and viewing do not grant execution", async t => {
  const first = await fixture(t, ["Goal met: A", "Goal met: B", "Goal met: A again"]);
  await first.send("/goal task A");
  const manager = first.session.sessionManager;
  const leaf = manager.getLeafId();
  await first.send("/goal task B");
  await first.session.navigateTree(leaf);
  await first.send("/goal");
  assert.equal(first.calls.length, 2);
  await first.send("/goal resume");
  assert.match(first.calls[2], /task A/);
  assert.doesNotMatch(first.calls[2], /task B/);

  const second = await fixture(t, ["Hi", "Goal stopped: no data"], undefined, manager);
  await second.send("hello");
  assert.doesNotMatch(second.calls[0], /Goal stopped:/);
  await second.send("/goal resume");
  assert.match(second.calls[1], /task A/);
  await second.send("/goal clear");
  await second.send("/goal resume");
  assert.equal(second.calls.length, 2);
});

test("the continuation limit holds even with repeated tool activity", async t => {
  const step = () => reply(fauxToolCall("read", { path: "missing" }), { stopReason: "toolUse" });
  const { send, calls } = await fixture(t, Array(9).fill([step, "partial"]).flat());
  await send("/goal inspect");
  assert.equal(calls.length, 18);
});

test("a separate session cannot resume a goal from another session", async t => {
  const first = await fixture(t, ["Goal met: done"]);
  await first.send("/goal private task");
  const other = await fixture(t, ["Hi"]);
  await other.send("/goal resume");
  await other.send("hello");
  assert.equal(other.calls.length, 1);
  assert.doesNotMatch(other.calls[0], /private task|Goal stopped:/);
});

test("multi-line evidence and blockers never need a confirmation turn", async t => {
  const reports = ["Goal met:\n- 2 tests pass", "Goal met: tests pass\n- no errors", "Goal stopped:\nApproval required."];
  for (const report of reports) {
    const { send, calls } = await fixture(t, [report]);
    await send("/goal check");
    assert.equal(calls.length, 1);
  }
});

test("resume preserves the order of a correction made while inactive, even after compaction", async t => {
  const { send, calls, session } = await fixture(t, ["Goal stopped: no paint", "OK", "Goal met: green", "Goal met: green"]);
  await send("/goal paint blue");
  await send("use green instead");
  await send("/goal resume");
  session.sessionManager.appendCompaction("brief", null, 100);
  session.refreshContext();
  await send("/goal resume");
  for (const request of calls.slice(2)) {
    assert.ok(request.includes("paint blue"));
    assert.ok(request.lastIndexOf("use green instead") > request.lastIndexOf("paint blue"));
  }
});

test("Esc during pre-start compaction stops the goal; an extension declining a cut does not", async t => {
  let interrupt = false;
  let interrupted = false;
  let preAborted;
  const { session, calls, send } = await fixture(t, ["setup", "Goal met: ok", options => {
    // Pi still enters streamSimple; an already aborted signal must prevent network work.
    preAborted = options.signal.aborted;
    return reply("cancelled");
  }, "ordinary"], pi => {
    pi.on("session_before_compact", () => {
      if (interrupt) {
        interrupted = true;
        session.abortCompaction();
      }
      return { cancel: true };
    });
  });
  session.settingsManager.getCompactionSettings = () => ({ enabled: true, reserveTokens: 127999, keepRecentTokens: 1 });
  await send("setup ".repeat(50));
  await send("/goal test");
  assert.equal(calls.length, 2);
  interrupt = true;
  await send("/goal second");
  assert.equal(interrupted, true);
  assert.equal(preAborted, true);
  assert.equal(session.messages.at(-1).stopReason, "aborted");
  interrupt = false;
  await send("ordinary");
  assert.equal(calls.length, 4);
  assert.doesNotMatch(calls.at(-1), /Goal stopped:/);
});
