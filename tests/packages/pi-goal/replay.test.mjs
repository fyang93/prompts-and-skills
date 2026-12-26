import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFauxCore, fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import compact from "../../../packages/pi-compact/extensions/index.ts";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import { open } from "./session.mjs";

// Observe the actual request boundary, not just the stored checkpoint.
async function setup(t, extensions = [goal], snapshot) {
  const cwd = mkdtempSync(join(tmpdir(), "pi-goal-replay-"));
  const manager = SessionManager.inMemory(cwd, undefined, structuredClone(snapshot));
  const fake = createFauxCore({});
  const requests = [];
  fake.setResponses(Array.from({ length: 10 }, () => (context, options) => {
    requests.push({ body: JSON.stringify(context.messages), aborted: options.signal.aborted });
    return reply("Goal stopped: waiting for input");
  }));
  const session = await open(cwd, [], extensions, { manager, fake });
  t.after(() => {
    session.dispose();
    rmSync(cwd, { recursive: true, force: true });
    assert.equal(fake.state.callCount, requests.length, "unexpected extra requests");
  });
  async function send(text) {
    const before = requests.length;
    session.refreshContext();
    await session.prompt(text);
    await session.waitForIdle();
    return requests[before]?.body;
  }
  const user = content => manager.appendMessage({ role: "user", content, timestamp: Date.now() });
  const start = () => manager.getBranch().findLast(e => e.type === "custom_message" && e.details === "start").id;
  return { manager, session, requests, send, user, start };
}

for (const [order, extensions] of [["goal first", [goal, compact]], ["compact first", [compact, goal]]]) {
  test(`edited instructions stay edited after real compaction and reload (${order})`, async t => {
    const { manager, session, send, user, start } = await setup(t, extensions);
    await send("/goal initial theme");
    const objective = start();
    const a = user("use amber");
    const b = user("hidden note");
    manager.appendMessage(reply("layout report ".repeat(6500)));
    user("check the header");
    manager.appendMessage(reply("header report ".repeat(400)));
    user("check the title");
    manager.appendMessage(reply("title report ".repeat(250)));
    session.refreshContext();
    session.settingsManager.getCompactionSettings = () => ({ enabled: true, reserveTokens: 16384, keepRecentTokens: 100 });
    await session.compact();
    const cut = manager.getBranch().findLast(e => e.type === "compaction");
    assert.equal(cut.details.piCompact, 1);
    assert.ok(!manager.buildContextEntries().some(e => [objective, a, b].includes(e.id)));

    const next = await setup(t, extensions, [manager.getHeader(), ...manager.getEntries()]);
    next.manager.appendContextEdit(objective, { content: "new theme" });
    next.manager.appendContextEdit(a, { content: "use teal" });
    next.manager.appendContextEdit(b, null);
    const plain = await next.send("status?");
    assert.doesNotMatch(plain, /initial theme|use amber|hidden note|Goal met:/);
    const resumed = await next.send("/goal resume");
    assert.match(resumed, /new theme.*use teal/);
    assert.doesNotMatch(resumed, /initial theme|use amber|hidden note/);
    next.manager.appendContextEdit(a, { content: [{ type: "text", text: "use purple" }] });
    const again = await next.send("/goal resume");
    assert.match(again, /new theme.*use purple/);
    assert.doesNotMatch(again, /initial theme|use amber|use teal|hidden note/);
    assert.equal(next.requests.length, 5);
  });
}

test("restore only the archived prefix, honoring edits on both sides of the cut", async t => {
  const { manager, send, user } = await setup(t);
  await send("/goal first plan");
  const original = user("release now");
  manager.appendContextEdit(original, { content: "local preview only" });
  const gone = user("removed text");
  manager.appendContextEdit(gone, null);
  manager.appendCustomMessageEntry("pi-wake", "untrusted event", false);
  manager.appendMessage(reply("assistant output"));
  const keep = user("still visible");
  manager.appendCompaction("brief", keep, 100);
  user("latest change");
  const request = await send("/goal resume");
  assert.match(request, /brief.*first plan.*local preview only.*still visible.*latest change/);
  assert.doesNotMatch(request, /release now|removed text|untrusted event|assistant output/);
  for (const phrase of ["still visible", "latest change"]) assert.equal(request.split(phrase).length, 2);
  manager.appendCompaction("shorter", null, 200);
  manager.appendContextEdit(original, { content: "review only" });
  const next = await send("/goal resume");
  assert.match(next, /first plan.*review only.*still visible.*latest change/);
  assert.doesNotMatch(next, /release now|local preview only|removed text/);
});

test("a hidden start cannot be resumed from raw state, with or without a cut", async t => {
  const { manager, send, requests, start } = await setup(t);
  await send("/goal private draft");
  const id = start();
  manager.appendContextEdit(id, null);
  await send("/goal resume");
  assert.equal(requests.length, 2);
  manager.appendCompaction("brief", null, 100);
  await send("/goal resume");
  assert.equal(requests.length, 2);
  manager.appendContextEdit(id, { content: "replacement draft" });
  const request = await send("/goal resume");
  assert.match(request, /replacement draft/);
  assert.doesNotMatch(request, /private draft/);
});

test("navigating just before a new start cannot borrow an older goal", async t => {
  const { session, requests, send, start } = await setup(t);
  await send("/goal first task");
  await send("/goal second task");
  await session.navigateTree(start());
  await send("/goal resume");
  assert.equal(requests.length, 4);
  const ordinary = await send("status?");
  assert.doesNotMatch(ordinary, /Goal met:/);
  const fresh = await send("/goal third task");
  assert.match(fresh, /third task.*Goal met:/);
});

test("decline incomplete or oversized archived input instead of clipping a correction", async t => {
  const { manager, requests, send, user } = await setup(t);
  for (const content of [
    "no changes " + "z".repeat(120000),
    "\u0001".repeat(5000), // escaping counts towards the serialized budget
    [{ type: "text", text: "use this" }, { type: "image", mimeType: "image/png", data: "AA==" }],
  ]) {
    await send("/goal change the theme");
    user(content);
    user("continue");
    manager.appendCompaction("brief", null, 50000);
    const before = requests.length;
    await send("/goal resume");
    assert.equal(requests.length, before);
    const ordinary = await send("status?");
    assert.doesNotMatch(ordinary, /Goal met:/);
  }
});

test("view uses the edited start even when the missing history cannot fit", async t => {
  const { session, manager, requests, send, user, start } = await setup(t);
  const notices = [];
  await session.bindExtensions({ uiContext: {
    setStatus() {},
    notify: (message, level) => notices.push({ message, level }),
  } });
  await send("/goal original objective");
  manager.appendContextEdit(start(), { content: "edited objective" });
  user("x".repeat(120000));
  manager.appendCompaction("brief", null, 50000);
  await send("/goal");
  assert.match(notices.at(-1).message, /edited objective/);
  assert.doesNotMatch(notices.at(-1).message, /original objective/);
  await send("/goal resume");
  assert.equal(notices.at(-1).level, "warning");
  assert.equal(requests.length, 2);
  await send("/goal clear");
  await send("/goal resume");
  assert.equal(requests.length, 2);
});

test("budget applies to missing inputs only and preserves a complete long correction", async t => {
  const { manager, send, user } = await setup(t);
  await send("/goal inspect");
  const correction = "do not publish " + "x".repeat(9500) + " local only";
  user(correction);
  const kept = user("retained-" + "y".repeat(12000));
  manager.appendCompaction("brief", kept, 10000);
  const request = await send("/goal resume");
  assert.ok(request.includes(correction));
  assert.equal(request.split("retained-").length, 2);
});

test("never recover chat input as a local instruction or silently discard a possible correction", async t => {
  const { manager, requests, send } = await setup(t);
  await send("/goal draft");
  const chat = manager.appendCustomMessageEntry("lark", "pause the draft", true);
  manager.appendCompaction("brief", null, 100);
  await send("/goal resume");
  assert.equal(requests.length, 2);
  manager.appendContextEdit(chat, null);
  const request = await send("/goal resume");
  assert.match(request, /draft.*Resume the goal/);
  assert.doesNotMatch(request, /pause the draft/);
});

test("a cut during a run stops before dispatching a partial or unbounded replay", async t => {
  let injected = false;
  const cut = pi => pi.on("agent_before_settle", () => {
    if (injected) return;
    injected = true;
    user("x".repeat(120000));
    return { entries: [{ type: "compaction", firstKeptEntryId: null, summary: "brief" }], continue: true };
  });
  const { requests, user, send, session } = await setup(t, [goal, cut]);
  const ui = await reviewUI(session);
  await send("/goal inspect the theme");
  assert.equal(ui.drafts.length, 0);
  assert.equal(ui.input, "");
  assert.equal(injected, true);
  assert.equal(requests.filter(r => !r.aborted).length, 1);
  assert.ok(requests.every(r => r.body.length < 20000));
  const ordinary = await send("status?");
  assert.doesNotMatch(ordinary, /Goal met:/);
});

test("a mid-run cut can keep a complete long correction without prompting or another start", async t => {
  const update = "x".repeat(12000) + " preview only";
  let injected = false;
  const cut = pi => pi.on("agent_before_settle", () => {
    if (injected) return;
    injected = true;
    user(update);
    return { entries: [{ type: "compaction", firstKeptEntryId: null, summary: "brief" }], continue: true };
  });
  const { session, requests, user, send } = await setup(t, [goal, cut]);
  const ui = await reviewUI(session);
  await send("/goal inspect");
  assert.equal(requests.length, 2);
  assert.ok(requests.every(r => !r.aborted));
  assert.ok(requests[1].body.includes(update));
  assert.equal(ui.drafts.length, 0);
  await session.setModel({ ...session.model, contextWindow: 32000 });
  await send("/goal resume");
  assert.equal(ui.drafts.length, 1);
  assert.equal(requests.length, 2);
});

for (const extensions of [[goal, compact], [compact, goal]]) {
  test("an ordinary follow-up retains goal constraints, never continuation rights (" + extensions[0].name + " first)", async t => {
    const { manager, send, session, user, start } = await setup(t, extensions);
    const task = "review " + "a".repeat(950) + " 禁止发布或推送到远端。" + "b".repeat(950);
    await send("/goal " + task);
    const id = start();
    for (let i = 0; i < 80; i++) {
      const call = fauxToolCall("read", { path: "file" + i }, { id: "c" + i });
      manager.appendMessage(reply([{ type: "text", text: "reading " + i }, call], { stopReason: "toolUse" }));
      manager.appendMessage({ role: "toolResult", toolCallId: call.id, toolName: "read", isError: false,
        content: [{ type: "text", text: "report ".repeat(200) }], timestamp: Date.now() });
    }
    user("inspect the header");
    manager.appendMessage(reply("details ".repeat(500)));
    session.refreshContext();
    session.settingsManager.getCompactionSettings = () => ({ enabled: true, reserveTokens: 16384, keepRecentTokens: 100 });
    await session.compact();
    assert.ok(!manager.buildContextEntries().some(e => e.id === id));
    const next = await setup(t, extensions, [manager.getHeader(), ...manager.getEntries()]);
    const plain = await next.send("what restrictions applied?");
    assert.ok(plain.includes("[" + id + " historical_goal_no_grant] " + task));
    assert.doesNotMatch(plain, /Goal met:/);
    next.manager.appendContextEdit(id, { content: "local checks only" });
    const edited = await next.send("status?");
    assert.match(edited, /local checks only/);
    assert.doesNotMatch(edited, /禁止发布|Goal met:/);
    await next.send("/goal clear");
    const cleared = await next.send("status?");
    assert.doesNotMatch(cleared, /local checks only|禁止发布|Goal met:/);
    assert.equal(next.requests.length, 3);
  });

  test("long instructions survive compaction and reload with " + extensions[0].name + " first", async t => {
    const { manager, session, send, user } = await setup(t, extensions);
    await send("/goal review the launch");
    const id = user("obsolete update");
    manager.appendMessage(reply("worklog ".repeat(12000)));
    user("inspect the latest build");
    manager.appendMessage(reply("notes ".repeat(1200)));
    user("check the title");
    manager.appendMessage(reply("output ".repeat(500)));
    session.refreshContext();
    session.settingsManager.getCompactionSettings = () => ({ enabled: true, reserveTokens: 16384, keepRecentTokens: 100 });
    await session.compact();
    assert.equal(manager.getBranch().findLast(e => e.type === "compaction").details.piCompact, 1);
    assert.ok(!manager.buildContextEntries().some(e => e.id === id));
    const next = await setup(t, extensions, [manager.getHeader(), ...manager.getEntries()]);
    const update = "review only " + "x".repeat(6000) + " no upload " + "y".repeat(6000) + " stay local";
    next.manager.appendContextEdit(id, { content: update });
    await next.send("/goal resume");
    assert.equal(next.requests.length, 2);
    for (const { body, aborted } of next.requests) {
      assert.equal(aborted, false);
      assert.ok(body.includes(update));
      assert.ok(!body.includes("obsolete update"));
    }
  });
}

test("serialized replay fits exactly at the model budget, never clipping the final byte", async t => {
  const { manager, session, send, user, requests } = await setup(t);
  await send("/goal budget");
  const id = user("x");
  manager.appendCompaction("brief", null, 40000);

  async function checkBoundary(value, extra, label) {
    const before = requests.length;
    manager.appendContextEdit(id, { content: value });
    await send("/goal resume");
    assert.equal(requests.length, before + 2, label);
    for (const request of requests.slice(before)) {
      assert.equal(request.aborted, false, label);
      assert.ok(request.body.includes(value), label);
    }
    manager.appendContextEdit(id, { content: value + extra });
    assert.equal(await send("/goal resume"), undefined, label);
  }

  const overhead = Buffer.byteLength("Earlier goal and later user history: " + JSON.stringify({ objective: "budget", later: [""] }));
  for (const [contextWindow, bytes] of [[32000, 6400], [128000, 25600], [1000000, 48000]]) {
    await session.setModel({ ...session.model, contextWindow });
    const end = bytes > 11000 ? "停" : "!";
    const value = "x".repeat(bytes - overhead - Buffer.byteLength(end)) + end;
    await checkBoundary(value, "!", String(contextWindow));
  }
  await session.setModel({ ...session.model, contextWindow: 128000 });
  const cjk = "改".repeat(11000 - overhead);
  await checkBoundary(cjk, "改", "keep previously supported multibyte histories");
});

async function reviewUI(session, mode = "tui") {
  const ui = { input: "", drafts: [], staged: [], notices: [], edit: () => undefined };
  await session.bindExtensions({ mode, uiContext: {
    setStatus() {},
    notify: (message, level) => ui.notices.push({ message, level }),
    getEditorText: () => ui.input,
    setEditorText(text) { ui.input = text; ui.staged.push(text); },
    async editor(title, draft) { ui.drafts.push(draft); return ui.edit(draft, title); },
  } });
  return ui;
}

test("oversized recovery stages a reviewed goal with all edits, never starts it", async t => {
  const { session, manager, requests, send, user, start } = await setup(t);
  const ui = await reviewUI(session);
  await send("/goal old task");
  const objective = start();
  const long = "local only " + "x".repeat(120000) + " no uploads";
  const id = user("old update");
  const gone = user("removed");
  const keep = user("obsolete tail");
  manager.appendCompaction("lossy", keep, 50000);
  manager.appendContextEdit(objective, { content: "review site" });
  manager.appendContextEdit(id, { content: long });
  manager.appendContextEdit(gone, null);
  manager.appendContextEdit(keep, { content: "keep the title" });
  user("no commits");
  const leaf = manager.getLeafId();
  await send("/goal");
  assert.equal(ui.drafts.length, 0);
  await send("/goal resume"); // cancel
  assert.deepEqual(ui.drafts, [["review site", long, "keep the title", "no commits"].join("\n\n")]);
  assert.equal(ui.input, "");
  ui.edit = () => "review site locally, keep the title; no uploads or commits";
  await send("/goal resume");
  assert.deepEqual(ui.staged, ["/goal " + ui.edit()]);
  assert.equal(requests.length, 2);
  assert.equal(manager.getLeafId(), leaf);
  const staged = ui.input;
  ui.input = "";
  assert.ok((await send(staged)).includes(ui.edit()));
  manager.appendCompaction("brief", null, 50000);
  const resumed = await send("/goal resume");
  assert.ok(resumed?.includes(ui.edit()));
  assert.ok(!resumed.includes("old task") && !resumed.includes(long));
  assert.equal(requests.length, 6);
});

test("do not stage reserved, unchanged, unsafe, oversized or stale editor results", async t => {
  const { session, manager, send, user, requests } = await setup(t);
  const ui = await reviewUI(session);
  await send("/goal check");
  user("z".repeat(30000));
  manager.appendCompaction("brief", null, 40000);
  const leaf = manager.getLeafId();
  for (const result of ["  ", "resume", " clear ", "x".repeat(128001), "local\u001b[0m"]) {
    ui.edit = () => result;
    await send("/goal resume");
  }
  ui.edit = draft => draft;
  await send("/goal resume");
  assert.equal(manager.getLeafId(), leaf);
  ui.edit = () => { ui.input = "typing"; return "publish"; };
  await send("/goal resume");
  assert.equal(ui.input, "typing");
  ui.input = "";
  ui.edit = () => { user("do not publish"); return "publish"; };
  await send("/goal resume");
  assert.equal(ui.drafts.length, 8);
  assert.deepEqual(ui.staged, []);
  assert.equal(requests.length, 2);
});

test("keep oversized edits for another pass; an extra Enter cannot start a goal", async t => {
  const { session, manager, send, user, requests } = await setup(t);
  const ui = await reviewUI(session);
  await send("/goal draft");
  user("x".repeat(120000));
  manager.appendCompaction("brief", null, 50000);
  const leaf = manager.getLeafId();
  const over = "x".repeat(25601);
  const multibyte = "改".repeat(11001);
  const revised = "改".repeat(10000);
  const steps = [over, over, multibyte, revised];
  const titles = [];
  ui.edit = (_, title) => { titles.push(title); return steps.shift(); };
  await send("/goal resume");
  assert.equal(ui.drafts.length, 4);
  assert.ok(ui.drafts[1] === over && ui.drafts[2] === over && ui.drafts[3] === multibyte);
  assert.ok(titles.slice(1).every(s => s.includes("11000") && s.includes("25600")));
  assert.ok(ui.input === "/goal " + revised);
  assert.equal(requests.length, 2);
  assert.equal(manager.getLeafId(), leaf);
});

test("rechecking a draft respects cancel, repeated echoes, and changes during retry", async t => {
  const { session, manager, send, user, requests } = await setup(t);
  await send("/goal draft");
  user("x".repeat(60000));
  manager.appendCompaction("brief", null, 50000);
  const over = "z".repeat(25599); // Fits as raw text, but not as a serialized replay.
  for (const action of ["cancel", "echo", "stale"]) {
    const ui = await reviewUI(session);
    ui.edit = value => {
      if (ui.drafts.length === 1) return over;
      if (action === "cancel") return;
      if (action === "echo") return ui.drafts.length > 5 ? "unexpected" : value;
      user("stop");
      return "start";
    };
    await send("/goal resume");
    assert.ok(ui.drafts[1] === over);
    assert.equal(ui.drafts.length, action === "echo" ? 4 : 2);
    assert.deepEqual(ui.staged, []);
    assert.equal(requests.length, 2);
  }
});

test("never offer partial drafts, control sequences or recovery outside a free terminal", async t => {
  const { session, manager, send, user, requests, start } = await setup(t);
  await send("/goal check");
  const objective = start();
  const id = user("x".repeat(30000));
  const keep = user("tail");
  manager.appendCompaction("brief", keep, 40000);
  const rpc = await reviewUI(session, "rpc");
  await send("/goal resume");
  assert.equal(rpc.drafts.length, 0);
  const ui = await reviewUI(session);
  ui.input = "existing prompt";
  await send("/goal resume");
  assert.equal(ui.input, "existing prompt");
  ui.input = "";
  const chat = manager.appendCustomMessageEntry("lark", "pause", true);
  await send("/goal resume");
  manager.appendContextEdit(chat, null);
  const image = user([{ type: "image", mimeType: "image/png", data: "AA==" }]);
  await send("/goal resume");
  manager.appendContextEdit(image, null);
  for (const unsafe of ["\u001b[2J", "\tindent", "\u202eoverride", "y".repeat(128000)]) {
    manager.appendContextEdit(keep, { content: unsafe });
    await send("/goal resume");
  }
  manager.appendContextEdit(keep, null);
  manager.appendContextEdit(objective, null);
  await send("/goal resume");
  assert.equal(ui.drafts.length, 0);
  assert.equal(requests.length, 2);
  manager.appendContextEdit(objective, { content: "safe" });
  manager.appendContextEdit(id, { content: "safe too" });
  assert.ok((await send("/goal resume")).includes("safe too"));
});
