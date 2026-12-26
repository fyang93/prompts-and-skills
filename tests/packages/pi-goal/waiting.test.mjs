import assert from "node:assert/strict";
import test from "node:test";
import { Type } from "typebox";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createFauxCore, fauxAssistantMessage as reply, fauxToolCall as call } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import wake from "../../../packages/pi-wake/extensions/index.ts";
import { open } from "./session.mjs";

const job = "11223344556677889900aabbccddeeff";
const receipt = JSON.stringify({ status: "submitted", wake: true, wakeId: job });
const waiting = "Review running.\n\nGoal waiting: " + job;
const shell = command => () => reply(call("bash", { command }), { stopReason: "toolUse" });
const other = "00112233445566778899aabbccddeeff";
const both = shell("echo '[" + receipt + "," + receipt.replace(job, other) + "]'");
const submit = shell("printf '%s\\n' 'receipt=example' '" + receipt + "'");

async function setup(t, script, { live = false, maxChecks, beforeWake, before = [], after = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pi-goal-await-"));
  const manager = SessionManager.inMemory(dir);
  const env = { XDG_CACHE_HOME: dir, PI_SESSION_ID: manager.getSessionId() };
  if (maxChecks !== undefined) env.PI_GOAL_MAX_CHECKS = String(maxChecks);
  for (const [name, value] of Object.entries(env)) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let emit, poll, input, status;
  const fake = createFauxCore({});
  const calls = [];
  fake.setResponses(script.map(step => context => {
    calls.push({ active: !!status, messages: context.messages });
    return typeof step === "function" ? step(context) : reply(step);
  }));
  const host = pi => {
    emit = pi.sendMessage;
    if (beforeWake) pi.on("before_agent_start", event => {
      if (event.messageType === "custom" && event.message.customType === "pi-wake") return beforeWake();
    });
  };
  const session = await open(dir, [], [...before, goal, wake, host, ...after], { manager, fake, tools: ["bash", "write", "goal_*"] });
  t.after(async () => {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    session.dispose();
  });
  const clock = t.mock.method(globalThis, "setInterval", fn => { poll = fn; return { unref() {} }; });
  await session.bindExtensions({ mode: "tui", commandContextActions: { waitForIdle: () => session.waitForIdle() },
    uiContext: {
      getEditorText: () => "", notify() {}, setStatus(k, value) { if (k === "goal") status = value; },
      select: async (_title, options) => options[1],
      onTerminalInput(fn) { input = fn; return () => { input = undefined; }; },
    },
  });
  clock.mock.restore();
  if (!live) poll = undefined;
  const send = async text => { await session.prompt(text); await session.waitForIdle(); };
  const deliver = async (key, owner = manager.getSessionId()) => {
    emit({ customType: "pi-wake", details: { id: "notice", session: owner, keys: [key].flat().map(id => "event:" + id + ".json") },
      display: false, content: "Background event: " + key }, { triggerTurn: true, deliverAs: "followUp" });
    await session.waitForIdle();
  };
  return { dir, send, session, manager, calls, deliver, poll, esc: () => input?.("\x1b"), active: () => !!status };
}

test("a delayed launch receipt from another goal cannot park its successor", { timeout: 5000 }, async t => {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  let late;
  const queue = pi => {
    pi.on("tool_result", async event => {
      if (event.toolName !== "bash") return;
      started.resolve();
      await release.promise;
    });
    pi.registerTool({
      name: "goal_queue", label: "Queue", description: "Start job.",
      parameters: Type.Object({}),
      async execute(id, args, signal, emit, ctx) {
        late = ctx.executeTool("bash", { command: "echo '" + receipt + "'" });
        await started.promise;
        return { content: [{ type: "text", text: "Queued" }], details: {} };
      },
    });
  };
  const { send, active, calls } = await setup(t, [
    () => reply(call("goal_queue", {}), { stopReason: "toolUse" }),
    "Queued", "Goal met: first submitted",
    async () => { release.resolve(); await late; return reply(waiting); },
    "Goal stopped: no job for this task",
  ], { before: [queue] });
  try {
    await send("/goal start first job");
    await send("/goal check the second job");
  } finally { release.resolve(); }
  assert.equal((await late).isError, false);
  assert.equal(active(), false);
  assert.equal(calls.length, 5);
});

test("a receipt rejected by a later tool hook cannot enable waiting", async t => {
  const veto = pi => pi.on("tool_result", () => ({ isError: true }));
  const { send, calls, active } = await setup(t, [submit, waiting, "Goal stopped: no valid job"], { after: [veto] });
  await send("/goal review");
  assert.equal(active(), false);
  assert.equal(calls.length, 3);
});

test("only a matching delivery continues a pending goal; no polling or unrelated extra requests", async t => {
  const { calls, manager, send, deliver, session, active } = await setup(t, [
    submit, waiting, "Other task", "Other session", "Checking the result", "Goal met: verified", "Duplicate",
  ]);
  await send("/goal review then verify");
  assert.equal(calls.length, 2);
  assert.ok(active());
  await deliver(job.slice(0, 16));
  await deliver(job, "another");
  assert.equal(calls.length, 4);
  assert.equal(manager.getBranch().filter(e => e.customType === "goal.checkpoint").length, 0);
  manager.appendCompaction("brief", null, 20000);
  session.refreshContext();
  await deliver(job);
  assert.equal(calls.length, 6);
  assert.ok(JSON.stringify(calls[4].messages).includes("review then verify"));
  assert.equal(active(), false);
  await deliver(job);
  assert.equal(calls.length, 7);
  assert.equal(fakeRequests(session), 7);
});

for (const [first, second] of [[job, other], [other, job]]) {
  test("parallel receipts: wake on " + first + ", then explicitly wait for " + second, async t => {
    const { send, deliver, calls, active, dir } = await setup(t, [
      both, "Review launched", waiting,
      "Checking first", shell("echo first >> verified"), "Goal waiting: " + second,
      "Duplicate", "Wrong session",
      "Checking second", shell("echo second >> verified"), "Goal met: verified both",
    ]);
    await send("/goal verify both");
    assert.equal(calls.length, 3);
    await deliver(first);
    assert.equal(calls.length, 6);
    assert.ok(active());
    await deliver(first);
    await deliver(second, "another");
    assert.equal(calls.length, 8);
    assert.equal(readFileSync(join(dir, "verified"), "utf8"), "first\n");
    await deliver(second);
    assert.equal(calls.length, 11);
    assert.equal(readFileSync(join(dir, "verified"), "utf8"), "first\nsecond\n");
    assert.equal(active(), false);
  });
}

for (const queue of ["steer", "followUp"]) {
  test(queue + " queued before settlement must reach the model before an automatic check", async t => {
    let sent = false;
    const enqueue = pi => pi.on("agent_before_settle", async () => {
      if (sent) return;
      sent = true;
      await session[queue]("stop now");
    });
    const { send, calls, session, active } = await setup(t, [
      "Still working", "Goal stopped: request withdrawn.", "Extra work",
    ], { before: [enqueue] });
    await send("/goal verify inventory");
    assert.ok(calls[1].messages.some(m => m.role === "user" && JSON.stringify(m.content).includes("stop now")));
    assert.equal(calls.length, 2);
    assert.equal(active(), false);
  });
}

test("a delivered result survives two mistaken blockers without another launch", async t => {
  const { send, deliver, calls, dir, active } = await setup(t, [
    submit, waiting, shell("printf 'retain 521da57'"),
    "Goal stopped: no data arrived.", "Goal stopped: the verdict is missing.",
    ctx => {
      const value = ctx.messages.findLast(m => m.role === "toolResult").content[0].text.trim();
      assert.equal(value, "retain 521da57");
      return reply(call("write", { path: "verdict", content: value }), { stopReason: "toolUse" });
    },
    "Goal met: stored the decision.",
  ]);
  await send("/goal save the review verdict verbatim");
  await deliver(job);
  assert.equal(readFileSync(join(dir, "verdict"), "utf8"), "retain 521da57");
  assert.equal(active(), false);
  assert.ok(calls.every(c => c.active));
  assert.equal(calls.length, 7);
});

for (const channel of ["steer", "followUp"]) {
  test(channel + " after a launch receipt prevents a stale write", { timeout: 5000 }, async t => {
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const { send, session, dir, active } = await setup(t, [
      "Ready to start", submit,
      async () => { entered.resolve(); await release.promise; return reply(
        call("write", { path: "release", content: "stale" }), { stopReason: "toolUse" });
      },
      "Goal stopped: user withdrew permission.", "Goal stopped: user withdrew permission.",
    ]);
    const work = send("/goal launch a review and prepare the release");
    await Promise.race([entered.promise, work]);
    try { await session[channel]("Stop now. Do not write anything."); }
    finally { release.resolve(); await work; }
    assert.equal(existsSync(join(dir, "release")), false);
    assert.equal(active(), false);
    assert.ok(session.messages.some(m => m.role === "user" && JSON.stringify(m.content).includes("Stop now")));
  });
}

test("a dependency discovered after a checkpoint gets its own wait decision", async t => {
  const { send, deliver, calls, dir, active } = await setup(t, [
    "Local work ready", submit, "Goal met: sent for review.", waiting,
    shell("printf checked > result"), "Goal met: checked", "Goal met: confirmed",
  ]);
  await send("/goal verify the review result");
  assert.ok(active());
  assert.equal(calls.length, 4);
  await deliver(job);
  assert.equal(readFileSync(join(dir, "result"), "utf8"), "checked");
  assert.equal(active(), false);
});

test("a merged delivery consumes both jobs and leaves unrelated keys visible", async t => {
  const unrelated = "abcdef0123456789";
  const { send, deliver, calls, active } = await setup(t, [
    both, waiting, "Goal waiting: " + other, "Goal met: both received", "Duplicate",
  ]);
  await send("/goal verify both");
  await deliver([unrelated, other, job, job]);
  assert.equal(calls.length, 4);
  assert.ok(JSON.stringify(calls[2].messages).includes(unrelated));
  assert.equal(active(), false);
  await deliver(other);
  assert.equal(calls.length, 5);
});

for (const input of ["How's it going?", "/goal resume"]) {
  test("the same pending job can still finish after " + input, async t => {
    const { send, deliver, calls, active, dir } = await setup(t, [
      submit, waiting, "No result yet. Goal waiting: " + job,
      shell("printf reviewed > final"), "Goal met: saved", "Goal met: checked",
    ]);
    await send("/goal review and save");
    await send(input);
    assert.equal(calls.length, 3);
    assert.ok(active());
    await deliver(job);
    assert.equal(readFileSync(join(dir, "final"), "utf8"), "reviewed");
    assert.equal(calls.length, 6);
    assert.equal(active(), false);
  });
}

test("new user input can end a wait without a confirmation request or later revival", async t => {
  const { send, deliver, calls, active } = await setup(t, [
    both, waiting, "Goal stopped: user cancelled.", "First notice", "Second notice",
  ]);
  await send("/goal verify both");
  await send("Leave the files as they are instead");
  assert.equal(active(), false);
  assert.equal(calls.length, 3);
  await deliver(job);
  await deliver(other);
  assert.deepEqual(calls.slice(3).map(c => c.active), [false, false]);
});

test("a correction queued during an unrelated notification also withdraws the wait", async t => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { session, send, deliver, calls, active } = await setup(t, [
    both, waiting, async () => {
      entered.resolve();
      await release.promise;
      return reply("Other event");
    }, "Goal stopped: user cancelled.", "Late notice",
  ]);
  await send("/goal original");
  const unrelated = deliver("abcdef0123456789");
  await entered.promise;
  try {
    await session.steer("Leave the files untouched");
  } finally {
    release.resolve();
    await unrelated;
  }
  assert.equal(active(), false);
  await deliver(job);
  assert.equal(calls.at(-1).active, false);
});

test("clear and immediately restart during wake startup, before the trigger enters history", async t => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { session, send, deliver, calls, active } = await setup(t, [
    both, waiting, "Goal met: old", "Goal met: finished", "Goal met: checked", "Late notice",
  ], { beforeWake() {
    entered.resolve();
    return release.promise;
  } });
  await send("/goal original");
  const waking = deliver(job);
  await entered.promise;
  let replacement;
  try {
    await session.prompt("/goal clear");
    replacement = session.prompt("/goal replacement");
  } finally {
    release.resolve();
    await Promise.all([waking, replacement]);
  }
  assert.ok(JSON.stringify(calls.at(-1).messages).includes("replacement"));
  assert.equal(active(), false);
  const n = calls.length;
  await deliver(other);
  assert.equal(calls.length, n + 1);
  assert.equal(calls.at(-1).active, false);
});

test("identical shell acknowledgments allow all 15 batches to be written", async t => {
  const step = shell("echo x >> backlog; echo ok");
  const { send, dir } = await setup(t, [
    ...Array.from({ length: 14 }, () => [step, "More batches"]).flat(),
    step, "Goal met: saved all batches",
  ]);
  await send("/goal append 15 batches to backlog");
  assert.equal(readFileSync(join(dir, "backlog"), "utf8"), "x\n".repeat(15));
});

test("changing idle stdout stops after 16 automatic continuations", async t => {
  const { send, calls, active } = await setup(t,
    Array.from({ length: 18 }, (_, n) => [shell("echo " + n), "Trying again"]).flat());
  await send("/goal try to get a useful answer");
  assert.equal(calls.length, (1 + 16) * 2); // Each turn includes a native tool follow-up.
  assert.equal(active(), false);
});

test("an invalid budget cannot replace or discard a parked goal", async t => {
  const { send, deliver, active, calls } = await setup(t, [
    submit, waiting, "Verdict received.", "Goal met: reviewed.",
  ], { maxChecks: 1 });
  await send("/goal review");
  process.env.PI_GOAL_MAX_CHECKS = "0";
  await send("/goal resume");
  await send("/goal replacement");
  assert.equal(calls.length, 2);
  assert.ok(active());
  await deliver(job);
  assert.equal(calls.length, 4);
  assert.ok(calls.every(c => c.active));
  assert.equal(active(), false);
});

test("a matched wake runs the job handler without replenishing a spent check", async t => {
  const { send, deliver, calls, active, dir } = await setup(t, [
    "Preparing review", submit, waiting,
    shell("echo reviewed > result"), "Checking verdict", "Extra check",
  ], { maxChecks: 1 });
  await send("/goal review and save the verdict");
  assert.equal(calls.length, 3);
  assert.ok(active());
  await deliver(job);
  assert.equal(readFileSync(join(dir, "result"), "utf8"), "reviewed\n");
  assert.equal(calls.length, 5);
  assert.equal(active(), false);
});

function fakeRequests(session) {
  return session.sessionManager.getBranch().filter(e => e.message?.role === "assistant").length;
}

for (const how of ["Esc","clear","replace","resume","switch","tree","shutdown"]) {
  test("a late completion cannot resurrect a wait after " + how, async t => {
    const { send, deliver, calls, active, session, esc } = await setup(t, [
      submit, waiting, ...(["resume","replace"].includes(how) ? ["Goal met: manual", "Goal met: confirmed"] : []), "Ordinary",
    ]);
    await send("/goal check");
    assert.ok(active());
    if (how === "Esc") esc();
    else if (how === "clear" || how === "resume") await send("/goal " + how);
    else if (how === "replace") await send("/goal replacement");
    else await session.extensionRunner.emit({ type: how === "shutdown" ? "session_shutdown" : "session_before_" + how, reason: "quit" });
    assert.equal(active(), false);
    const n = calls.length;
    await deliver(job);
    assert.equal(calls.length, n+1);
    assert.equal(calls.at(-1).active, false);
  });
}

for (const [name, step, report] of [
  ["unknown ticket", submit, waiting.replace(job, "0".repeat(32))],
  ["failed launch", shell("echo '" + receipt + "'; exit 1"), waiting],
  ["example", submit, "Example:\n\n```\n" + waiting + "\n```"],
  ["quoted inline wait", submit, "Example: `Goal waiting: " + job + "`"],
  ["no listener promised", shell("echo '" + receipt.replace("true","false") + "'"), waiting],
]) test(name + " cannot park a goal", async t => {
  const { send, calls, active } = await setup(t, [step, report, "Goal stopped: check the job manually"]);
  await send("/goal verify");
  assert.equal(calls.length, 3);
  assert.equal(active(), false);
});

test("a real pi-wake background job completes a dependent file after Pi settles", async t => {
  const wakeCLI = resolve(import.meta.dirname, "../../../packages/pi-wake/skills/pi-wake/scripts/pi-wake");
  const { dir, send, calls, active, manager, poll, session } = await setup(t, [
    shell(`"${wakeCLI}" watch --background --label inventory -- sh -c 'printf 72 > count'`),
    ctx => {
      const result = JSON.parse(ctx.messages.findLast(m => m.role === "toolResult").content[0].text);
      assert.equal(result.status, "started");
      return reply("Goal waiting: " + result.id);
    },
    "Checking inventory",
    shell("cp count verified"),
    "Goal met: verified.",
  ], { live: true });
  await send("/goal verify inventory");
  assert.ok(active());
  assert.equal(calls.length, 2);
  assert.equal(existsSync(join(dir, "verified")), false);
  const inbox = join(dir, "pi-wake", "inbox", manager.getSessionId());
  for (let i = 0; i < 100 && !existsSync(inbox); i++) await new Promise(r => setTimeout(r, 20));
  await poll();
  await session.waitForIdle();
  assert.equal(readFileSync(join(dir, "verified"), "utf8"), "72");
  assert.equal(calls.length, 5);
  assert.equal(active(), false);
});
