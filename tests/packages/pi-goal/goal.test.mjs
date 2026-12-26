import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFauxCore, fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-ai";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import { open } from "./session.mjs";

function checked(report) {
  return [report, report];
}

async function fixture(t, responses, observer, manager) {
  const cwd = mkdtempSync(join(tmpdir(), "pi-goal-"));
  const fake = createFauxCore({});
  const calls = [];
  fake.setResponses(responses.map(response => async (context, options) => {
    calls.push(JSON.stringify(context.messages));
    return typeof response === "function" ? response(options) : reply(response);
  }));
  const extensions = Array.isArray(observer) ? observer : [goal, observer].filter(Boolean);
  const session = await open(cwd, [], extensions, { manager, fake });
  // TUI and RPC bind this command action; the bare SDK default is a no-op.
  await session.bindExtensions({ commandContextActions: { waitForIdle: () => session.waitForIdle() } });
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
  const { session, send, calls } = await fixture(t, [...checked("Goal stopped: pending"), ...checked("Goal met: done")]);
  await send("/goal run checks");
  assert.equal(calls.length, 2);
  assert.match(calls[1], /Goal checkpoint/);
  await send("/goal resume");
  const visible = session.messages.filter(m => m.role === "custom" && m.display);
  assert.deepEqual(visible.map(m => m.customType), ["goal", "goal"]);
  assert.equal(calls.length, 4);
  assert.equal(calls[2].match(/run checks/g)?.length, 1);
  assert.equal(calls[3].match(/Goal checkpoint/g)?.length, 2);
});

test("blockers and provider errors terminate without polling", async t => {
  const { send, calls } = await fixture(t, [
    ...checked("Cannot proceed. Goal stopped: missing credentials"),
    () => reply("", { stopReason: "error", errorMessage: "offline" }),
  ]);
  await send("/goal upload");
  assert.equal(calls.length, 2);
  await send("/goal retry upload");
  assert.equal(calls.length, 3);
});

test("text-only intermediate answers can lead to a deliverable", async t => {
  const { send, calls } = await fixture(t, [
    "Parsed the constraints.", "Compared the options.", "Goal met: Option B meets both constraints.",
  ]);
  await send("/goal choose the best option in chat");
  assert.equal(calls.length, 3);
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

for (const choice of ["default", "dismiss", "replace", "leave", "stale", "no UI"]) {
  test("running goal replacement: " + choice, async t => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const offered = Promise.withResolvers();
    const decide = Promise.withResolvers();
    const cancelled = ["replace", "leave", "stale"].includes(choice);
    let signal, prompts = 0;
    const { session, calls, send } = await fixture(t, [
      async options => {
        signal = options.signal;
        entered.resolve();
        await release.promise;
        return reply("Goal met: original done");
      },
      ...(choice === "replace" ? checked("Goal met: second done") : ["Goal met: original done"]),
    ]);
    if (choice !== "no UI") await session.bindExtensions({ mode: "tui", uiContext: {
      notify() {}, setStatus() {}, onTerminalInput() { return () => {}; },
      async select(_, options) {
        prompts++;
        offered.resolve();
        if (choice === "stale") await decide.promise;
        return choice === "default" ? options[0] : choice === "dismiss" ? undefined : options[1];
      },
    } });
    const original = send("/goal original");
    await entered.promise;
    const pending = session.prompt("/goal replacement");
    try {
      if (choice === "stale") {
        await offered.promise;
        await session.prompt("/goal clear");
        decide.resolve();
      }
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(prompts, choice === "no UI" ? 0 : 1);
      assert.equal(signal.aborted, cancelled);
      assert.equal(calls.length, 1);
      if (choice === "leave") {
        await session.extensionRunner.emit({ type: "session_before_switch", reason: "new" });
      }
    } finally {
      release.resolve();
      await Promise.all([original, pending]);
    }
    assert.equal(calls.length, choice === "replace" ? 3 : cancelled ? 1 : 2);
    if (choice === "replace") assert.match(calls[1], /replacement/);
    else assert.ok(!session.messages.some(m => m.role === "custom" && m.content === "replacement"));
  });
}

for (const phase of ["stream", "continuation", "clear again", "Esc", "exit", "compact", "short compact", "tree"]) {
  test("clear then immediately set a goal: " + phase, async t => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const hold = async () => {
      entered.resolve();
      await release.promise;
      return reply("partial");
    };
    const { session, calls, send } = await fixture(t, [
      phase === "stream" ? hold : "partial", ...checked("Goal met: replacement"), ...checked("Goal met: resumed"),
    ], pi => {
      pi.on("agent_before_settle", async event => {
        if (phase !== "stream" && event.continue) await hold();
      });
      pi.on("session_before_compact", () => ({ cancel: true }));
    });
    let input;
    const warnings = [];
    await session.bindExtensions({ mode: "tui", uiContext: {
      notify(text, type) { if (type === "warning") warnings.push(text); },
      setStatus() {},
      select() { assert.fail("clear must bypass replacement confirmation"); },
      onTerminalInput(fn) { input = fn; return () => { input = undefined; }; },
    } });
    if (phase === "compact") {
      session.settingsManager.getCompactionSettings = () => ({ enabled: true, reserveTokens: 100, keepRecentTokens: 1 });
      session.sessionManager.appendMessage({ role: "user", content: "intro".repeat(100), timestamp: 1 });
      session.sessionManager.appendMessage(reply("response".repeat(100)));
      session.refreshContext();
    }
    const active = send("/goal original");
    await entered.promise;
    const original = session.sessionManager.getBranch().find(e => e.type === "custom_message" && e.details === "start");
    await session.prompt("/goal clear");
    const replacement = session.prompt("/goal replacement");
    let operation;
    try {
      if (phase === "clear again") await session.prompt("/goal clear");
      if (phase === "Esc") input?.("\x1b");
      if (phase === "exit") operation = session.abort().then(() =>
        session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }));
      if (phase === "compact" || phase === "short compact") operation = assert.rejects(session.compact());
      if (phase === "tree") operation = session.abort().then(() => session.navigateTree(original.id));
      assert.equal(calls.length, 1);
    } finally {
      release.resolve();
      await Promise.all([active, operation, replacement]);
    }
    assert.equal(input, undefined);
    if (phase !== "stream" && phase !== "continuation") {
      if (phase === "clear again") await send("/goal resume");
      assert.equal(calls.length, 1);
      return;
    }
    assert.deepEqual(warnings, []);
    assert.equal(calls.length, 3);
    assert.match(calls[1], /replacement/);
    await send("/goal resume");
    assert.equal(calls.length, 5);
    const starts = session.messages.filter(m => m.role === "custom" && m.details === "start");
    assert.deepEqual(starts.map(m => m.content), ["original", "replacement"]);
  });
}

test("only the current objective can start after a replacement, including during shutdown", async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const { session, calls, send } = await fixture(t, [
    async () => { entered.resolve(); await release.promise; return reply("unfinished"); },
    ...checked("Goal met: done"),
  ]);
  const choices = [1, 0, 1];
  const notices = [];
  await session.bindExtensions({ mode: "tui", uiContext: {
    notify(text) { notices.push(text); }, setStatus() {}, onTerminalInput() { return () => {}; },
    select: async (_, options) => options[choices.shift()],
  } });
  const original = send("/goal original");
  await entered.promise;
  const change = session.prompt("/goal second");
  await new Promise(resolve => setImmediate(resolve));
  await session.prompt("/goal declined");
  await session.prompt("/goal");
  assert.match(notices.at(-1), /second/);
  const final = session.prompt("/goal final");
  await new Promise(resolve => setImmediate(resolve));
  await session.prompt("/goal");
  assert.match(notices.at(-1), /final/);
  release.resolve();
  await Promise.all([original, change, final]);
  assert.equal(calls.length, 3);
  const starts = session.messages.filter(m => m.role === "custom" && m.details === "start");
  assert.deepEqual(starts.map(m => m.content), ["original", "final"]);
});

test("a new goal submitted during settlement does not wait for itself", { timeout: 3000 }, async t => {
  const { session, send, calls } = await fixture(t, [...checked("Goal met: old"), "partial", "Goal met: new"], pi => {
    let first = true;
    pi.on("agent_settled", async () => {
      if (!first) return;
      first = false;
      await session.prompt("/goal replacement");
    });
  });
  await send("/goal old");
  assert.equal(calls.length, 4);
  assert.match(calls[3], /replacement/);
});

for (const mode of ["tui", "rpc"]) {
  test(mode + " exit with an earlier slow shutdown handler cannot launch the replacement", async t => {
    const input = new EventEmitter();
    t.mock.getter(process, "stdin", () => input);
    const entered = Promise.withResolvers(), release = Promise.withResolvers(), cleanup = Promise.withResolvers();
    const { session, send, calls } = await fixture(t, [
      async () => { entered.resolve(); await release.promise; return reply("partial"); },
      "Goal met: should not run",
    ], [pi => pi.on("session_shutdown", () => cleanup.promise), goal]);
    await session.bindExtensions({ mode, uiContext: {
      setStatus() {}, notify() {}, onTerminalInput() { return () => {}; },
    } });
    const original = send("/goal original");
    await entered.promise;
    await session.prompt("/goal clear");
    const change = session.prompt("/goal replacement");
    await new Promise(resolve => setImmediate(resolve));
    // Interactive Pi stops terminal input before disposing; RPC disposes on EOF.
    input.emit(mode === "tui" ? "pause" : "end");
    const shutdown = session.abort().then(() =>
      session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }));
    release.resolve();
    try {
      await Promise.all([original, change]);
      assert.equal(calls.length, 1);
    } finally {
      cleanup.resolve();
      await shutdown;
    }
  });
}

test("confirming as the previous goal settles cannot run an ordinary one-shot prompt", async t => {
  const entered = Promise.withResolvers(), finish = Promise.withResolvers();
  const offered = Promise.withResolvers(), settling = Promise.withResolvers(), release = Promise.withResolvers();
  const { session, send, calls } = await fixture(t, [
    async () => { entered.resolve(); await finish.promise; return reply("Goal met: old"); },
    "Goal met: old", "partial", "Goal met: new",
  ], [pi => {
    pi.on("agent_settled", async () => { settling.resolve(); await release.promise; });
  }, goal]);
  let editor = "";
  await session.bindExtensions({ mode: "tui", uiContext: {
    setStatus() {}, notify() {}, onTerminalInput() { return () => {}; },
    getEditorText: () => editor, setEditorText(text) { editor = text; },
    async select(_, options) { offered.resolve(); await settling.promise; return options[1]; },
  } });
  const original = send("/goal old");
  await entered.promise;
  const change = session.prompt("/goal replacement");
  await offered.promise;
  finish.resolve();
  await settling.promise;
  await new Promise(resolve => setImmediate(resolve));
  release.resolve();
  await Promise.all([original, change]);
  assert.equal(editor, "");
  assert.equal(calls.length, 4);
  assert.match(calls[3], /replacement/);
});

for (const queue of ["steer", "followUp"]) {
  test("RPC clear and replace preserves Pi's " + queue + " without a second command", async t => {
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const { session, send, calls } = await fixture(t, [
      async () => { entered.resolve(); await release.promise; return reply("partial"); },
      "partial", ...(queue === "followUp" ? checked("Goal met: new") : ["Goal met: new"]),
    ]);
    await session.bindExtensions({ mode: "rpc", uiContext: { setStatus() {}, notify() {} } });
    const active = send("/goal original");
    await entered.promise;
    await session[queue]("avoid red");
    await session.prompt("/goal clear");
    const replacement = session.prompt("/goal replacement");
    release.resolve();
    await Promise.all([active, replacement]);
    // Steering joins the first turn; a queued follow-up runs before the checkpoint.
    assert.equal(calls.length, queue === "followUp" ? 4 : 3);
    assert.match(calls[1], /replacement/);
    assert.match(calls.at(-1), /Goal checkpoint/);
    assert.equal(calls[2].match(/avoid red/g)?.length, 1);
    assert.equal(session.pendingMessageCount, 0);
  });
}

test("failed start cannot latch goal mode or hijack a later ordinary message", async t => {
  const { session, send, calls } = await fixture(t, [...checked("Goal met: fixed"), "Hello"]);
  const model = session.model;
  session.agent.state.model = undefined;
  await send("/goal missing model");
  session.agent.state.model = model;
  await send("/goal clear");
  await send("/goal fixed");
  assert.equal(calls.length, 2);
  assert.match(calls[0], /fixed/);
  await send("hello");
  assert.equal(calls.length, 3);
  assert.doesNotMatch(calls[2], /Goal stopped:/);
});

for (const draft of ["", "unsent"]) {
  test("goal finishes while replacement is unconfirmed; preserve editor " + JSON.stringify(draft), async t => {
    const entered = Promise.withResolvers(), release = Promise.withResolvers(), offered = Promise.withResolvers();
    const { session, calls, send } = await fixture(t, [
      async () => { entered.resolve(); await release.promise; return reply("Goal met: done"); },
      "Goal met: done",
    ]);
    let editor = draft;
    const notifications = [];
    await session.bindExtensions({ mode: "tui", uiContext: {
      setStatus() {}, notify(text) { notifications.push(text); },
      getEditorText: () => editor, setEditorText(text) { editor = text; },
      select(_, options, { signal }) {
        offered.resolve();
        return new Promise(resolve => signal.addEventListener("abort", () => resolve(undefined), { once: true }));
      },
    } });
    const original = send("/goal original");
    await entered.promise;
    const replacement = session.prompt("/goal not confirmed");
    await offered.promise;
    release.resolve();
    await Promise.all([original, replacement]);
    assert.equal(calls.length, 2);
    assert.equal(editor, draft || "/goal not confirmed");
    assert.ok(notifications.length);
  });
}

test("steering survives an intervening full compaction and explicit resume", async t => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { session, send, calls } = await fixture(t, [
    async () => { entered.resolve(); await release.promise; return reply("original"); },
    "partial", "Goal met: green only", ...checked("Goal met: green only"),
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
  assert.equal(calls.length, 5);
  assert.match(calls[3], /paint blue.*green instead/);
});

test("branch, restart, clearing and viewing do not grant execution", async t => {
  const first = await fixture(t, [...checked("Goal met: A"), ...checked("Goal met: B"), ...checked("Goal met: A again")]);
  await first.send("/goal task A");
  const manager = first.session.sessionManager;
  const leaf = manager.getLeafId();
  await first.send("/goal task B");
  await first.session.navigateTree(leaf);
  await first.send("/goal");
  assert.equal(first.calls.length, 4);
  await first.send("/goal resume");
  assert.equal(first.calls.length, 6);
  assert.match(first.calls[4], /task A/);
  assert.doesNotMatch(first.calls[4], /task B/);

  const second = await fixture(t, ["Hi", ...checked("Goal stopped: no data")], undefined, manager);
  await second.send("hello");
  assert.doesNotMatch(second.calls[0], /Goal stopped:/);
  await second.send("/goal resume");
  assert.match(second.calls[1], /task A/);
  await second.send("/goal clear");
  await second.send("/goal resume");
  assert.equal(second.calls.length, 3);
});

test("repeated failed tools stop at the same budget as text-only work", async t => {
  const step = () => reply(fauxToolCall("read", { path: "missing" }), { stopReason: "toolUse" });
  for (const batch of [[step, "partial"], ["partial"]]) {
    const { send, calls } = await fixture(t, Array(18).fill(batch).flat());
    await send("/goal inspect");
    assert.equal(calls.length, 17 * batch.length);
  }
});

test("a separate session cannot resume a goal from another session", async t => {
  const first = await fixture(t, checked("Goal met: done"));
  await first.send("/goal private task");
  assert.equal(first.calls.length, 2);
  const other = await fixture(t, ["Hi"]);
  await other.send("/goal resume");
  await other.send("hello");
  assert.equal(other.calls.length, 1);
  assert.doesNotMatch(other.calls[0], /private task|Goal stopped:/);
});

test("quoting completion reports cannot prevent the remaining deliverable", async t => {
  const examples = [
    '示例：“Goal met: all green”。接下来写入验收文件。',
    "Example: `Goal stopped: missing step`. I will now finish the file.",
    "Example:\n\n```text\nGoal met: all green\n```\n\nOne step left.",
    "Prior output:\n\n> Goal stopped: unavailable\n\nNow available.",
    "Old log:\n\n    Goal met: shipped\n\nVerifying the current version.",
    "The format is [Goal met: example](https://example.org). Now writing.",
    "A previous draft:\n~~~\nGoal stopped: authorization needed\n~~~",
    "~~Goal met: all green~~\n\nStill missing the actual result.",
  ];
  for (const example of examples) await t.test(example, async t => {
    const { send, session, calls } = await fixture(t, [
      example,
      () => reply(fauxToolCall("write", { path: "result.txt", content: "verified" }), { stopReason: "toolUse" }),
      "**Goal met:** saved the required file.",
    ]);
    await send("/goal Explain the old report and write verified to result.txt.");
    assert.equal(calls.length, 3, example);
    assert.equal(readFileSync(join(session.sessionManager.getCwd(), "result.txt"), "utf8"), "verified");
  });
});

test("a closing bullet can report a goal, but a list of examples cannot stop work", async t => {
  for (const report of [
    "- Goal met: wrote the file.",
    "1. Checked the inputs.\n2. **Goal stopped:** no approval.",
    "- Goal met:\n  - tests pass",
  ]) {
    const { send, calls } = await fixture(t, [...checked(report), "Unexpected continuation"]);
    await send("/goal check");
    assert.equal(calls.length, 2, report);
  }
  for (const example of [
    "Examples:\n- Goal stopped: missing credentials",
    "- `Goal met: old`",
    "- > Goal stopped: missing credentials",
    "- Goal met: example only\n- Still verifying the result.",
  ]) {
    const { send, calls } = await fixture(t, [example, "Goal met: verified"]);
    await send("/goal check");
    assert.equal(calls.length, 2, example);
  }
});

test("an example followed by a real report does not cause a redundant request", async t => {
  for (const report of [
    "Example: `Goal met: green`.\n\n**Goal stopped:** missing credentials",
    "Examples:\n\n> Goal stopped: blocked\n\nGoal met: the job now passes",
    "All done. Goal met: wrote the file.",
    "## Goal stopped:\n\nAccess has not been granted.",
    "已验证。Goal met: 全部通过。",
  ]) {
    const { send, calls } = await fixture(t, [...checked(report), "Unexpected continuation"]);
    await send("/goal verify");
    assert.equal(calls.length, 2, report);
  }
});

test("multi-line evidence and blockers get exactly one checkpoint", async t => {
  const reports = ["Goal met:\n- 2 tests pass", "Goal met: tests pass\n- no errors", "Goal stopped:\nApproval required."];
  for (const report of reports) {
    const { send, calls } = await fixture(t, checked(report));
    await send("/goal check");
    assert.equal(calls.length, 2);
  }
});

test("resume preserves the order of a correction made while inactive, even after compaction", async t => {
  const { send, calls, session } = await fixture(t, [
    ...checked("Goal stopped: no paint"), "OK", ...checked("Goal met: green"), ...checked("Goal met: green"),
  ]);
  await send("/goal paint blue");
  await send("use green instead");
  await send("/goal resume");
  session.sessionManager.appendCompaction("brief", null, 100);
  session.refreshContext();
  await send("/goal resume");
  assert.equal(calls.length, 7);
  for (const request of calls.slice(3)) {
    assert.ok(request.includes("paint blue"));
    assert.ok(request.lastIndexOf("use green instead") > request.lastIndexOf("paint blue"));
  }
});

test("Esc during pre-start compaction stops the goal; an extension declining a cut does not", async t => {
  let interrupt = false;
  let interrupted = false;
  let preAborted;
  const { session, calls, send } = await fixture(t, ["setup", ...checked("Goal met: ok"), options => {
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
  assert.equal(calls.length, 3);
  interrupt = true;
  await send("/goal second");
  assert.equal(interrupted, true);
  assert.equal(preAborted, true);
  assert.equal(session.messages.at(-1).stopReason, "aborted");
  interrupt = false;
  await send("ordinary");
  assert.equal(calls.length, 5);
  assert.doesNotMatch(calls.at(-1), /Goal stopped:/);
});
