import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFauxCore, fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import { open } from "./session.mjs";

async function setup(t, responses, manager) {
  const cwd = mkdtempSync(join(tmpdir(), "goal-status-"));
  manager ??= SessionManager.inMemory(cwd);
  const fake = createFauxCore({});
  fake.setResponses(responses.map(r => typeof r === "function" ? r : () => typeof r === "string" ? reply(r) : r));
  const session = await open(cwd, [], [goal], { fake, manager, tools: ["bash"] });
  let notice, input, status;
  await session.bindExtensions({
    mode: "tui", commandContextActions: { waitForIdle: () => session.waitForIdle() },
    uiContext: {
      getEditorText: () => "", notify(text) { notice = text; },
      setStatus(key, text) { if (key === "goal") status = text; },
      onTerminalInput(fn) { input = fn; return () => { input = undefined; }; },
    },
  });
  t.after(() => {
    session.dispose();
    rmSync(cwd, { recursive: true });
  });
  async function send(text) {
    await session.prompt(text);
    await session.waitForIdle();
  }
  async function inspect() {
    const leaf = manager.getLeafId(), calls = fake.state.callCount;
    notice = undefined;
    await session.prompt("/goal");
    assert.equal(manager.getLeafId(), leaf);
    assert.equal(fake.state.callCount, calls);
    assert.ok(notice?.includes("audit"));
    assert.ok(!notice.includes("PRIVATE"));
    return notice;
  }
  return { send, inspect, manager, session, esc: () => input?.("\x1b"), fake, status: () => status };
}

test("same objective distinguishes reports, errors and unverified stops without echoing private details", async t => {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const { send, inspect, session } = await setup(t, [
    "Goal met: PRIVATE", "Goal met: PRIVATE", "Goal stopped: PRIVATE", "Goal stopped: PRIVATE",
    reply("", { stopReason: "error", errorMessage: "PRIVATE" }),
    ...Array(17).fill("Working"),
    async () => { started.resolve(); await release.promise; return reply("Goal met: PRIVATE"); },
  ]);
  const states = new Set();
  for (const action of ["audit", "resume", "resume", "resume"]) {
    await send("/goal " + action);
    states.add(await inspect());
  }
  const running = send("/goal resume");
  await started.promise;
  const abort = session.abort();
  release.resolve();
  await Promise.all([running, abort]);
  states.add(await inspect());
  assert.equal(states.size, 5);
});

test("only an explicit resume buys another check after exhaustion", async t => {
  const before = process.env.PI_GOAL_MAX_CHECKS;
  t.after(() => {
    if (before === undefined) delete process.env.PI_GOAL_MAX_CHECKS;
    else process.env.PI_GOAL_MAX_CHECKS = before;
  });
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const { send, inspect, fake, status } = await setup(t, [
    "Preparing", async () => {
      started.resolve();
      await release.promise;
      return reply("First part only");
    }, "Ordinary reply",
    "Finished the second part", "Goal met: both parts verified.",
  ]);
  for (const bad of ["", "0", "-1", "2.5", "3x", " 2 ", "02", "9007199254740992"]) {
    process.env.PI_GOAL_MAX_CHECKS = bad;
    await send("/goal audit");
    assert.equal(fake.state.callCount, 0);
  }
  process.env.PI_GOAL_MAX_CHECKS = "1";
  const running = send("/goal audit");
  await Promise.race([started.promise, running]);
  try {
    assert.match(status(), /\b0\b/);
    assert.match(await inspect(), /\b0\b/);
  } finally { release.resolve(); await running; }
  assert.equal(fake.state.callCount, 2);
  const exhausted = await inspect();
  await send("hello");
  assert.equal(fake.state.callCount, 3);
  assert.equal(await inspect(), exhausted);
  await send("/goal resume");
  assert.equal(fake.state.callCount, 5);
  assert.notEqual(await inspect(), exhausted);
});

test("historical reports are branch-local and ordinary replies cannot replace or restart them", async t => {
  const manager = SessionManager.inMemory(process.cwd());
  manager.appendCustomEntry("goal", "audit");
  const start = manager.appendCustomMessageEntry("goal", "audit", true, "start");
  const met = manager.appendMessage(reply("Goal met: PRIVATE"));
  const first = await setup(t, ["Goal stopped: PRIVATE"], manager);
  const reported = await first.inspect();
  await first.send("PRIVATE question");
  assert.equal(await first.inspect(), reported);
  assert.equal(first.fake.state.callCount, 1);
  manager.branch(start);
  manager.appendMessage(reply("Goal stopped: PRIVATE"));
  assert.notEqual(await first.inspect(), reported);
  manager.branch(met);
  assert.equal(await first.inspect(), reported);
});

test("only the correlated local job ID is shown while waiting; Esc ends the wait", async t => {
  const id = "a123456789abcdef".repeat(2);
  const receipt = JSON.stringify({ status: "submitted", wake: true, wakeId: id, payload: "PRIVATE" });
  const { send, inspect, manager, esc, fake } = await setup(t, [
    reply(fauxToolCall("bash", { command: `echo '${receipt}'` }), { stopReason: "toolUse" }),
    "Goal waiting: " + id, "Goal met: PRIVATE",
  ]);
  const old = process.env.PI_WAKE_ACTIVE_SESSION;
  process.env.PI_WAKE_ACTIVE_SESSION = manager.getSessionId();
  t.after(() => {
    if (old === undefined) delete process.env.PI_WAKE_ACTIVE_SESSION;
    else process.env.PI_WAKE_ACTIVE_SESSION = old;
  });
  await send("/goal audit");
  assert.ok((await inspect()).includes(id));
  esc();
  const stopped = await inspect();
  assert.ok(!stopped.includes(id));
  await send("PRIVATE question");
  assert.equal(await inspect(), stopped);
  assert.equal(fake.state.callCount, 3);
});
