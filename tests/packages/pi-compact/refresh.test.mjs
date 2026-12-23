import assert from "node:assert/strict";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { checkpoint } from "../../../packages/pi-compact/extensions/checkpoint.ts";
import { registerRefresh } from "../../../packages/pi-compact/extensions/refresh.ts";

const user = content => ({ role: "user", content, timestamp: 0 });
const details = { piCompact: 1, limit: 3200, focus: "landmark" };

function dispatch() {
  let context;
  registerRefresh({ on(name, handler) { if (name === "context") context = handler; } });
  return async (sessionManager, messages = sessionManager.buildSessionProjection().messages) =>
    (await context({ type: "context", messages }, { sessionManager }))?.messages ?? messages;
}

function compact(sm, keep) {
  const branch = sm.getBranch();
  const end = keep === null ? branch.length : branch.findIndex(e => e.id === keep);
  const summary = checkpoint(branch, end, details.limit, details.focus);
  return sm.appendCompaction(summary, keep, 5000, details, true);
}

test("refreshes the raw prefix on dispatch and resume without rewriting the session", async () => {
  const sm = SessionManager.inMemory();
  const old = sm.appendMessage(user("old permission"));
  const gone = sm.appendMessage(user("hidden"));
  const keep = sm.appendMessage(user("retained"));
  const cut = compact(sm, keep);
  sm.appendContextEdit(old, { content: "superseded" });
  sm.appendContextEdit(gone, null);
  sm.appendContextEdit(old, { content: "new decision " + "a".repeat(1500) + "landmark " + "b".repeat(1500) });
  sm.appendMessage(user("next"));

  const resumed = SessionManager.inMemory(undefined, undefined,
    JSON.parse(JSON.stringify([sm.getHeader(), ...sm.getEntries()])));
  for (const manager of [sm, resumed]) {
    const messages = manager.buildSessionProjection().messages;
    const before = structuredClone(messages);
    const result = await dispatch()(manager, messages);
    assert.deepEqual(result.slice(1), before.slice(1));
    assert.deepEqual(result[0], { ...before[0], summary: checkpoint(manager.getBranch(), 2, details.limit, details.focus) });
    assert.match(result[0].summary, /new decision/);
    assert.match(result[0].summary, /landmark/);
    assert.doesNotMatch(result[0].summary, /old permission|superseded|hidden|retained|next/);
    assert.deepEqual(messages, before);
    assert.equal(manager.getEntry(cut).summary, before[0].summary);
  }
});

test("retain-none edits are branch local, including after switching back and compacting again", async () => {
  const send = dispatch();
  const sm = SessionManager.inMemory();
  const id = sm.appendMessage(user("original"));
  const cut = compact(sm, null);
  const left = sm.appendContextEdit(id, { content: "left" });
  assert.match((await send(sm))[0].summary, /left/);
  sm.branch(cut);
  assert.match((await send(sm))[0].summary, /original/);
  sm.appendContextEdit(id, null);
  assert.doesNotMatch((await send(sm))[0].summary, /original|left/);
  sm.branch(left);
  assert.match((await send(sm))[0].summary, /left/);

  sm.appendCompaction("foreign", null, 1000, { piCompact: 2 }, true);
  sm.appendContextEdit(id, { content: "right" });
  assert.equal((await send(sm))[0].summary, "foreign");
});

test("verify once on first use, then only re-read the branch after a new edit to archived evidence", async () => {
  const send = dispatch();
  const sm = SessionManager.inMemory();
  const old = sm.appendMessage(user("original"));
  const keep = sm.appendMessage(user("recent"));
  compact(sm, keep);
  const getBranch = sm.getBranch.bind(sm);
  let reads = 0;
  sm.getBranch = (...args) => { reads++; return getBranch(...args); };
  const check = async (expected, count) => {
    reads = 0;
    assert.match((await send(sm))[0].summary, expected);
    assert.equal(reads, count);
  };
  await check(/original/, 1);
  await check(/original/, 0);
  sm.appendContextEdit(keep, null);
  await check(/original/, 0);
  sm.appendContextEdit(old, { content: "edited" });
  await check(/edited/, 1);
  sm.appendMessage(user("another turn"));
  sm.appendContextEdit(keep, { content: "recent again" });
  await check(/edited/, 0);
  sm.appendContextEdit(old, null);
  await check(/^History/, 1);
  assert.doesNotMatch((await send(sm))[0].summary, /edited|original/);
});

test("a broken cut or replacement on resume cannot expose the original", async () => {
  const sm = SessionManager.inMemory();
  const id = sm.appendMessage(user("secret"));
  compact(sm, null);
  sm.appendContextEdit(id, null);
  sm.appendMessage(user("kept"));
  for (const type of ["compaction", "context_edit"]) {
    const entries = structuredClone([sm.getHeader(), ...sm.getEntries()]);
    const entry = entries.find(e => e.type === type);
    if (type === "compaction") entry.firstKeptEntryId = "missing";
    else entry.replacement = {};
    const resumed = SessionManager.inMemory(undefined, undefined, entries);
    assert.deepEqual(await dispatch()(resumed), [user("kept")]);
  }
});

test("unusable budget or failed rebuild never falls back to stale evidence", async () => {
  for (const limit of [1, 1800]) {
    const sm = SessionManager.inMemory();
    const id = sm.appendMessage(user("secret"));
    sm.appendCompaction("secret", null, 1000, { piCompact: 1, limit }, true);
    sm.appendContextEdit(id, null);
    sm.appendMessage(user("still here"));
    if (limit === 1800) sm.getBranch = () => { throw new Error("unavailable"); };
    assert.deepEqual(await dispatch()(sm), [user("still here")]);
  }
});
