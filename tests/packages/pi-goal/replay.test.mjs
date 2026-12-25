import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFauxCore, fauxAssistantMessage as reply } from "@earendil-works/pi-ai";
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
  });
  async function send(text) {
    const before = requests.length;
    session.refreshContext();
    await session.prompt(text);
    await session.waitForIdle();
    if (requests.length > before) return requests.at(-1).body;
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
    assert.equal(next.requests.length, 3);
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
  assert.equal(requests.length, 1);
  manager.appendCompaction("brief", null, 100);
  await send("/goal resume");
  assert.equal(requests.length, 1);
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
  assert.equal(requests.length, 2);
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
  assert.equal(requests.length, 1);
  await send("/goal clear");
  await send("/goal resume");
  assert.equal(requests.length, 1);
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
  assert.equal(requests.length, 1);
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
  const { requests, user, send } = await setup(t, [goal, cut]);
  await send("/goal inspect the theme");
  assert.equal(injected, true);
  assert.equal(requests.filter(r => !r.aborted).length, 1);
  assert.ok(requests.every(r => r.body.length < 20000));
  const ordinary = await send("status?");
  assert.doesNotMatch(ordinary, /Goal met:/);
});
