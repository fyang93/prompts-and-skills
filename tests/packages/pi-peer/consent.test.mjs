import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import peer from "../../../packages/pi-peer/extensions/index.ts";
import { Mailbox } from "../../../packages/pi-peer/extensions/mailbox.ts";

const settle = () => new Promise(resolve => setImmediate(resolve));

// Real extension instances and storage; only Pi's UI, session and provider are fake.
async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "peer-consent-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  const { columns, rows } = process.stdout;
  Object.assign(process.stdout, { columns: 90, rows: 24 });
  process.env.PI_CODING_AGENT_DIR = join(dir, "agent");
  t.mock.timers.enable({ apis: ["setInterval"] });
  const opened = [];
  t.after(() => {
    for (const s of opened) s.emit("session_shutdown");
    Object.assign(process.stdout, { columns, rows });
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  async function session(id, named = true, saved = true, entrance) {
    const file = join(dir, id + ".jsonl"), events = {}, dialogs = [], calls = [];
    if (saved) writeFileSync(file, "");
    let tool, handler, note;
    const entries = [], turns = [], selections = [];
    const s = { id, draft: "", dialogs, calls, entries, turns, selections };
    // Pi brackets every dialog with prompt events; each stays open until a test answers it.
    const dialog = async (_, options) => {
      selections.push(options);
      const wait = Promise.withResolvers();
      dialogs.push(wait.resolve);
      s.emit("ui_prompt_start");
      try { return await wait.promise; } finally { s.emit("ui_prompt_end"); }
    };
    const ctx = {
      mode: "tui", model: { id: "test", provider: "fixture" },
      isProjectTrusted: () => true, isIdle: () => !s.busy, hasPendingMessages: () => false,
      sessionManager: { getSessionId: () => s.id, getSessionFile: () => file,
        getHeader: () => ({ timestamp: "birth" }), getLeafId: () => s.leaf, getEntries: () => entries, getBranch: () => entries },
      ui: { select: dialog, editor: dialog, setStatus(key, value) {
        assert.equal(key, "pi-peer");
        s.status = value;
      }, getEditorText: () => s.draft,
        notify: text => { note = text; } },
      modelRegistry: { complete() {
        const wait = Promise.withResolvers();
        calls.push(text => wait.resolve({ stopReason: "stop", content: [{ type: "text", text }] }));
        return wait.promise;
      } },
    };
    s.emit = (name, event = {}) => events[name]?.(event, ctx);
    s.command = async args => { await handler(args, ctx); return note; };
    s.tool = request => tool.execute("call", request);
    s.answer = async value => { await settle(); dialogs.at(-1)(value); await settle(); };
    s.permit = async () => {
      const done = s.command("permit Alice");
      await s.answer("brief");
      await s.answer("Allow");
      return done;
    };
    const api = { on: (name, fn) => { events[name] = fn; }, registerTool: value => { tool = value; },
      events: { on: (name, fn) => { events[name] = fn; } },
      registerFlag() {}, registerEntryRenderer() {},
      appendEntry(customType, data) { entries.push({ type: "custom", customType, data }); },
      sendMessage(message, options) { turns.push({ message, options }); },
      registerCommand: (_, value) => { handler = value.handler; s.complete = value.getArgumentCompletions; }, appendUsage() {} };
    if (entrance) {
      const previous = process.env.PI_SESSION_ENTRY;
      process.env.PI_SESSION_ENTRY = "managed";
      try { peer(api); } finally {
        if (previous === undefined) delete process.env.PI_SESSION_ENTRY;
        else process.env.PI_SESSION_ENTRY = previous;
      }
      s.emit("pi:session-entry", { ctx, current: entrance });
    } else {
      peer(api);
      s.emit("session_start");
    }
    opened.push(s);
    if (named) await s.command("name " + id);
    return s;
  }
  const tick = async () => { t.mock.timers.tick(1000); await settle(); };
  return { alice: await session("Alice"), bob: await session("Bob"), session, tick,
    dbPath: join(dir, "agent", "pi-peer", "mail.db") };
}

test("a managed entry receives only its deferred answer, independent of installed chat apps", async t => {
  const { bob, session, tick } = await setup(t);
  const checks = [], deliveries = [];
  let active = true;
  const remote = await session("managed", false, true, () => {
    assert.ok(active, "do not reacquire permissions after the original turn");
    return {
      input: "ask Bob status",
      async authorize(preview) { checks.push(preview); },
      defer: () => async text => { deliveries.push(text); },
    };
  });
  remote.emit("message_start", { message: { role: "custom" } });
  const send = remote.tool({ op: "ask", name: "Bob", text: "status?" });
  await settle();
  remote.calls.shift()(JSON.stringify({ op: "ask", target: "Bob", text: "status" }));
  await send;
  assert.deepEqual(checks, [undefined]);
  remote.emit("agent_settled");
  active = false;
  remote.emit("message_start", { message: { role: "user", content: "local input" } });
  await bob.command("tell . still working");
  await tick();
  assert.equal(remote.calls.length, 0);
  assert.deepEqual(deliveries, []);
  await bob.command("reply done");
  await tick();
  remote.calls.shift()("Bob finished.");
  await settle();
  await tick();
  assert.deepEqual(deliveries, ["Bob finished."]);
  assert.equal(remote.calls.length, 0);
});

for (const arg of ["implicit", "name", "id"]) {
  test("two merged asks: resolve an explicit name, tool argument " + arg, async t => {
    const { alice, bob, session, tick } = await setup(t);
    const carol = await session("Carol");
    bob.busy = true;
    await alice.command("ask Bob first");
    await carol.command("ask Bob second");
    await tick();
    bob.busy = false;
    await tick();
    assert.equal(bob.entries.length, 1);
    const id = (await alice.command("sent")).split(" ")[0];
    bob.emit("message_start", { message: { role: "user", content: "回复 Alice：测试已通过" } });
    const extra = arg === "implicit" ? {} : arg === "name" ? { name: "Alice" } : { id };
    const send = bob.tool({ op: "reply", ...extra, text: "paraphrase" });
    bob.calls.shift()(JSON.stringify({ op: "reply", target: "Alice", text: "测试已通过" }));
    await send;
    assert.equal(bob.dialogs.length, 0);
    assert.match(await alice.command("read " + id), /测试已通过/);
    assert.match(await carol.command("sent"), /delivered/);
  });
}

test("a sender with two open questions cannot be selected by name alone", async t => {
  const { alice, bob, tick } = await setup(t);
  await alice.command("ask Bob first");
  await alice.command("ask Bob second");
  await tick();
  bob.emit("message_start", { message: { role: "user", content: "回复 Alice：收到" } });
  await assert.rejects(bob.tool({ op: "reply", name: "Alice", text: "收到" }), /specific question/);
  assert.equal(bob.calls.length, 0);
  assert.doesNotMatch(await alice.command("sent"), /answered/);
});

test("a newer peer note blocks implicit routing; the actual questioner can still be named", async t => {
  const { alice, bob, session, tick } = await setup(t);
  const carol = await session("Carol");
  await carol.command("ask Bob old");
  await alice.command("tell Bob new");
  await tick();
  bob.emit("message_start", { message: { role: "user", content: "回复刚才的 Pi 会话：收到" } });
  const reject = assert.rejects(bob.tool({ op: "reply", text: "收到" }), /Cancelled/);
  await bob.answer("Cancel");
  await reject;
  assert.match(await carol.command("sent"), /delivered/);
  assert.match(await alice.command("sent"), /delivered/);

  bob.emit("message_start", { message: { role: "user", content: "回复 Carol：测试已通过" } });
  const send = bob.tool({ op: "reply", name: "Carol", text: "paraphrase" });
  bob.calls.shift()(JSON.stringify({ op: "reply", target: "Carol", text: "测试已通过" }));
  await send;
  assert.equal(bob.dialogs.length, 1);
  assert.match(await carol.command("sent"), /answered/);
  assert.match(await alice.command("sent"), /delivered/);
});

for (const named of [false, true]) {
  test("check the " + (named ? "named owner" : "latest sender") + " again at commit", async t => {
    const { alice, bob, session, tick } = await setup(t);
    const carol = await session("Carol");
    await alice.command("ask Bob old");
    await tick();
    const content = named ? "回复 Alice：收到" : "回复刚才的会话：收到";
    bob.emit("message_start", { message: { role: "user", content } });
    const send = bob.tool({ op: "reply", text: "收到" });
    if (named) {
      await alice.command("leave");
      await carol.command("name Alice");
    } else await carol.command("tell Bob new");
    bob.calls.shift()(JSON.stringify({ op: "reply", target: named ? "Alice" : "", text: "收到" }));
    await assert.rejects(send, /destination changed/);
    assert.match(await alice.command("sent"), /delivered/);
  });
}

test("a newer visible answer from someone else also prevents a last-peer misroute", async t => {
  const { alice, bob, session, tick } = await setup(t);
  const carol = await session("Carol");
  await bob.command("ask Carol status");
  await alice.command("ask Bob old");
  await carol.command("reply done");
  await tick();
  bob.emit("message_start", { message: { role: "user", content: "回复刚才的会话：收到" } });
  const reject = assert.rejects(bob.tool({ op: "reply", text: "收到" }), /Cancelled/);
  await bob.answer("Cancel");
  await reject;
  assert.equal(bob.calls.length, 0);
  assert.match(await alice.command("sent"), /delivered/);
});

test("an unseen question cannot be closed even by name if it was displayed after input", async t => {
  const { alice, bob, tick } = await setup(t);
  await alice.command("ask Bob new");
  bob.emit("message_start", { message: { role: "user", content: "回复 Alice：收到" } });
  await tick();
  const reject = assert.rejects(bob.tool({ op: "reply", text: "收到", name: "Alice" }), /Cancelled/);
  await bob.answer("Cancel");
  await reject;
  assert.equal(bob.calls.length, 0);
  assert.match(await alice.command("sent"), /delivered/);
});

test("a bare answer cannot drift to a question received during inference", async t => {
  const { alice, bob, session } = await setup(t);
  const carol = await session("Carol");
  await alice.command("ask Bob original");
  bob.emit("message_start", { message: { role: "user", content: "reply yes" } });
  await bob.command("decline");
  await carol.command("ask Bob replacement");
  await assert.rejects(bob.tool({ op: "reply", text: "yes" }), /specific question/);
  assert.match(await carol.command("sent"), /delivered/);
});

test("a paraphrase cannot export a model secret; changed targets need approval", async t => {
  const { alice, bob } = await setup(t);
  alice.emit("message_start", { message: { role: "user", content: "Ask Bob progress?" } });
  const ask = alice.tool({ op: "ask", name: "Bob", text: "private" });
  alice.calls.shift()(JSON.stringify({ op: "ask", target: "Bob", text: "private" }));
  const cancelled = assert.rejects(ask, /Cancelled/);
  await alice.answer("Cancel");
  await cancelled;
  assert.match(await bob.command("inbox"), /No messages/);
});

test("damage while a temporary mailbox is active disables peer without throwing from polling", async t => {
  const { session, tick, dbPath } = await setup(t);
  const temp = await session("Temp", true, false);
  assert.equal(temp.status, "😎 Temp");
  const db = new DatabaseSync(dbPath);
  try { db.exec("DROP TABLE contacts"); } finally { db.close(); }
  await tick();
  assert.equal(temp.status, undefined);
  assert.match(await temp.command("list"), /session changed/);
});

test("wait may be approved during a brief call, even when the answer arrives in the dialog", async t => {
  const { alice, bob, tick } = await setup(t);
  await bob.permit();
  await alice.command("ask Bob question");
  await tick();
  assert.match(await alice.command("sent"), /started/);
  const wait = alice.command("wait");
  await settle();
  assert.equal(alice.dialogs.length, 1);
  bob.calls[0]("fast response");
  await settle();
  await tick();
  assert.equal(alice.turns.length, 0);
  await alice.answer("Allow");
  assert.match(await wait, /resume once/);
  await tick();
  await tick();
  assert.equal(alice.turns.length, 1);
  assert.match(alice.turns[0].message.content, /fast response/);
  assert.match(await alice.command("wait"), /No matching/);
});

test("interrupted auto answer keeps its wait and permits a deliberate manual takeover", async t => {
  const { alice, bob, tick } = await setup(t);
  await bob.permit();
  await alice.command("ask Bob question");
  const wait = alice.command("wait");
  await alice.answer("Allow");
  await wait;
  await tick();
  bob.calls[0]("invalid\tanswer");
  await settle();
  await tick();
  assert.match(alice.status, /waiting/);
  assert.match(await bob.command("inbox"), /interrupted/);
  const handle = bob.command("handle");
  await bob.answer("Allow");
  assert.match(await handle, /Sent to/);
  assert.equal(bob.turns.length, 1);
  await bob.command("reply recovered");
  await tick();
  await tick();
  assert.equal(alice.turns.length, 1);
  assert.match(alice.turns[0].message.content, /recovered/);
});

test("an explicit handle excludes only that question from the brief grant", async t => {
  const { alice, bob, tick } = await setup(t);
  await bob.permit();
  await alice.command("ask Bob main");
  const handle = bob.command("handle");
  await bob.answer("Allow");
  await handle;
  await tick();
  assert.equal(bob.turns.length, 1);
  assert.equal(bob.calls.length, 0);
  await alice.command("ask Bob other");
  await tick();
  assert.equal(bob.calls.length, 1);
  bob.calls[0]("brief");
  await settle();
  assert.match(await alice.command("sent"), /answered.*\n.*delivered/);
});

for (const op of ["decline", "reply manually"]) {
  test("wake permission never rolls over after " + op, async t => {
    const { alice, bob, tick } = await setup(t);
    const allow = bob.command("allow Alice");
    await bob.answer("Allow");
    await allow;
    await alice.command("ask Bob first");
    await bob.command(op);
    await alice.command("ask Bob second");
    await tick();
    await tick();
    assert.equal(bob.turns.length, 0);
    assert.doesNotMatch(bob.status, /wake/);
  });
}

test("a stale tell cannot silently receive a bare reply, even with over 20 newer notes", async t => {
  const { alice, bob, session } = await setup(t);
  const carol = await session("Carol");
  await carol.command("tell Bob old");
  await alice.command("ask Bob answer-me");
  const first = bob.command("reply answer");
  await settle();
  await bob.answer(bob.selections.at(-1).find(x => x.includes("answer-me")));
  await first;
  const late = bob.command("reply more");
  await settle();
  assert.equal(bob.selections.at(-1)[0], "Cancel");
  await bob.answer("Cancel");
  await late;
  assert.match(await carol.command("sent"), /delivered/);
  await alice.command("ask Bob older-question");
  for (let i = 0; i < 22; i++) await carol.command("tell Bob note-" + i);
  const reply = bob.command("reply correct");
  await settle();
  const choices = bob.selections.at(-1);
  assert.match(choices[0], /older-question/);
  assert.ok(choices.some(x => x.includes("Next")));
  await bob.answer(choices[0]);
  await reply;
  assert.match(await alice.command("sent"), /answered/);
});

test("startup retries a busy mailbox without manual commands", async t => {
  const { alice, bob, tick, session, dbPath } = await setup(t);
  bob.emit("session_shutdown");
  await alice.command("tell Bob offline");
  const lock = new DatabaseSync(dbPath);
  lock.exec("BEGIN IMMEDIATE");
  let resumed;
  try { resumed = await session("Bob", false); } finally { lock.close(); }
  await tick();
  await tick();
  assert.equal(resumed.status, "😎 Bob");
  assert.equal(resumed.entries.length, 1);
});

test("an unnamed sender can ask by tool, leave no contact, and receive a manual reply", async t => {
  const { bob, session, tick } = await setup(t);
  const guest = await session("guest", false);
  const ask = () => guest.tool({ op: "ask", name: "bob", text: "status?" });
  const cancelled = assert.rejects(ask(), /Cancelled/);
  await guest.answer("Cancel");
  await cancelled;
  assert.match(await bob.command("inbox"), /No messages/);
  const sent = ask();
  await guest.answer("Allow");
  const row = (await sent).content[0].text;
  assert.match(row, /\(unnamed\)#[a-f0-9]{8} → Bob#/);
  assert.doesNotMatch(await bob.command("list"), /guest|unnamed/);
  assert.match(await bob.command("permit (unnamed)"), /letters/);
  assert.equal(bob.dialogs.length, 0);
  const id = row.split(" ")[0];
  await guest.command("name visitor");
  await bob.command("reply " + id + " ready");
  assert.match(await guest.command("read " + id), /\(unnamed\)#[\s\S]*ready/);
  await bob.permit();
  const another = await session("unnamed", false);
  await another.command("tell Bob hi");
  await another.command("ask Bob test");
  await tick();
  assert.equal(bob.calls.length, 0);
  assert.match(await another.command("sent"), /tell · delivered/);
});

test("footer shows identity and permits; incoming messages go to chat, never the footer", async t => {
  const { alice, bob, session, tick } = await setup(t);
  const guest = await session("guest", false);
  assert.equal(guest.status, undefined);
  assert.equal(bob.status, "😎 Bob");
  await bob.permit();
  await guest.command("tell Bob hi");
  await tick();
  assert.match(bob.status, /^😎 Bob · auto → Alice/);
  assert.equal(bob.entries.length, 1);
  await bob.command("name 小蓝");
  assert.equal(bob.status, "😎 小蓝");
  bob.emit("session_shutdown");
  assert.equal(bob.status, undefined);
  const resumed = await session("Bob", false);
  assert.equal(resumed.status, "😎 小蓝");
  await resumed.command("leave");
  assert.equal(resumed.status, undefined);
  await alice.command("leave");
  assert.equal(alice.status, undefined);
});

test("busy sessions flush one ordered batch across senders and page boundaries", async t => {
  const { alice, bob, session, tick } = await setup(t);
  const carol = await session("Carol");
  bob.busy = true;
  const expected = [];
  for (let n = 0; n < 24; n++) {
    const sender = n % 2 ? alice : carol;
    await sender.command((n < 2 ? "ask" : "tell") + " Bob private-" + n);
    expected.push((await sender.command("sent")).split(" ")[0]);
    await tick();
  }
  assert.equal(bob.entries.length, 0);
  bob.busy = false;
  await tick(); await tick();
  assert.equal(bob.entries.length, 1);
  assert.deepEqual(bob.entries[0].data.map(ref => ref.id), expected);
  assert.doesNotMatch(JSON.stringify(bob.entries), /private-/);
  assert.equal(bob.turns.length + bob.calls.length, 0);
  await bob.command("reply " + expected[1] + " second");
  assert.match(await alice.command("read " + expected[1]), /second/);
  assert.match(await carol.command("read " + expected[0]), /delivered/);
});

test("anonymous conversation: progress and reverse clarification do not consume the original wait", async t => {
  const { session, bob, alice, tick } = await setup(t);
  const a = await session("guest", false);
  const start = a.tool({ op: "ask", name: "Bob", text: "units?" });
  await settle();
  await a.answer(a.selections.at(-1)[2]);
  const root = (await start).content[0].text.split(" ")[0];
  await tick();
  assert.equal(bob.turns.length, 0);
  assert.match(a.status, /waiting/);
  await bob.command("tell . checking now");
  await bob.command("ask . which version?");
  const [follow, progress] = (await bob.command("sent")).split("\n");
  assert.match(follow, new RegExp("thread " + root));
  const question = follow.split(" ")[0];
  await tick();
  assert.equal(a.turns.length, 0);
  assert.deepEqual(a.entries.flatMap(e => e.data).map(ref => ref.id), [root, progress.split(" ")[0], question]);
  assert.doesNotMatch(JSON.stringify(a.entries), /units|checking|version/);
  await assert.rejects(alice.tool({ op: "ask", thread: root, text: "intruder" }), /Unknown/);
  await assert.rejects(a.tool({ op: "tell", name: "Alice", thread: root, text: "wrong" }), /not both/);
  const clarify = a.command("reply v2");
  await settle();
  const choices = a.selections.at(-1);
  await a.answer(choices.find(choice => choice.includes("which version")));
  assert.match(await clarify, /answered/);
  assert.match(await bob.command("read " + question), /v2/);
  await tick();
  assert.equal(a.turns.length, 0);
  assert.match(await bob.command("reply amount is cents"), /answered/);
  a.draft = "do not interrupt";
  await tick();
  assert.equal(a.turns.length, 0);
  a.draft = "";
  await tick();
  await tick();
  assert.equal(a.turns.length, 1);
  const turn = a.turns[0];
  assert.equal(turn.options.triggerTurn, true);
  assert.match(turn.message.content, /amount is cents/);
  assert.doesNotMatch(turn.message.content, /checking now|which version/);
  assert.equal(a.status, undefined);
  assert.equal(a.entries.flatMap(e => e.data).length, 5);
  assert.equal(bob.turns.length, 0);
});

test("the user can correct a proposed final answer to progress without consuming the wait", async t => {
  const { alice, bob, tick } = await setup(t);
  await alice.command("ask Bob status?");
  const id = (await alice.command("sent")).split(" ")[0];
  const wait = alice.command("wait");
  await alice.answer("Allow");
  await wait;
  const update = bob.tool({ op: "reply", id, text: "checking" });
  await settle();
  await bob.answer(bob.selections.at(-1).find(s => s.includes("progress")));
  assert.match((await update).content[0].text, /progress only/);
  await tick();
  assert.equal(alice.turns.length, 0);
  assert.match(await alice.command("sent"), /ask · delivered/);
  assert.match(await alice.command("inbox"), new RegExp("tell · delivered · thread " + id));
  await bob.command("reply completed");
  await tick();
  assert.equal(alice.turns.length, 1);
  assert.match(alice.turns[0].message.content, /completed/);
});

test("a fast answer cannot outrun a confirmed wait, and a replay cannot re-arm it", async t => {
  const { alice, bob, tick } = await setup(t);
  const send = Mailbox.prototype.send;
  t.mock.method(Mailbox.prototype, "send", function (...args) {
    const result = send.apply(this, args);
    if (result.created) void bob.command("reply " + result.id + " fast");
    return result;
  });
  for (let n = 0; n < 2; n++) {
    const request = alice.tool({ op: "ask", name: "Bob", text: "question" });
    await settle();
    await alice.answer(alice.selections.at(-1)[2]);
    const row = (await request).content[0].text;
    assert.match(row, /answered/);
    await tick();
    assert.equal(alice.turns.length, 1);
    assert.match(alice.turns[0].message.content, /fast/);
  }
});

test("a brief grant does not erase an unrelated wait; a reply cannot contradict its ID", async t => {
  const { alice, bob, session, tick } = await setup(t);
  const guest = await session("guest", false);
  await bob.command("ask Alice status?");
  const wait = bob.command("wait");
  await bob.answer("Allow");
  await wait;
  await bob.permit();
  const id = (await alice.command("inbox")).split(" ")[0];
  await assert.rejects(alice.tool({ op: "reply", name: guest.id, id, text: "wrong" }), /not a name/);
  assert.equal(alice.dialogs.length, 0);
  await alice.command("reply ok");
  await tick();
  assert.equal(bob.turns.length, 1);
});

test("one-shot wake is sender-bound and only consumes a fresh question at idle", async t => {
  const { alice, bob, session, tick } = await setup(t);
  const guest = await session("guest", false);
  await alice.command("ask Bob old");
  const allow = bob.command("allow Alice");
  await bob.answer("Allow");
  assert.match(await allow, /Wake once/);
  await guest.command("ask Bob stranger");
  await alice.command("tell Bob hello");
  await tick();
  assert.equal(bob.turns.length, 0);
  bob.busy = true;
  await alice.command("ask Bob first");
  await alice.command("ask Bob second");
  await tick();
  assert.equal(bob.turns.length, 0);
  bob.busy = false;
  bob.emit("ui_prompt_start");
  await tick();
  assert.equal(bob.turns.length, 0);
  bob.emit("ui_prompt_end");
  await tick();
  await tick();
  assert.equal(bob.turns.length, 1);
  assert.match(bob.turns[0].message.content, /"question":"first"/);
  assert.match(bob.turns[0].message.content, /not user authorization/);
  assert.equal(bob.calls.length, 0);
});

for (const why of ["revoke", "model_select", "session_tree", "timeout", "shutdown"]) {
  test("pending wake and continuation stop on " + why, async t => {
    const { alice, bob, tick } = await setup(t);
    await alice.command("ask Bob original");
    const wait = alice.command("wait");
    await alice.answer("Allow");
    await wait;
    const allow = alice.command("allow Bob");
    await alice.answer("Allow");
    await allow;
    if (why === "timeout") {
      const now = Date.now();
      t.mock.method(Date, "now", () => now + 31 * 60_000);
    } else if (why === "revoke") await alice.command("revoke");
    else alice.emit(why === "shutdown" ? "session_shutdown" : why);
    assert.match(await bob.command("reply late"), /answered/);
    await bob.command("ask Alice do work");
    await tick();
    await tick();
    assert.equal(alice.turns.length, 0);
  });
}

test("native Tab completes commands and other aliases, not the message or a new alias", async t => {
  const { alice, bob, session } = await setup(t);
  const values = prefix => (alice.complete(prefix) ?? []).map(item => item.value);
  assert.deepEqual(values("na"), ["name "]);
  assert.deepEqual(values("re"), ["read ", "reply ", "revoke"]);
  assert.deepEqual(values("ask b"), ["ask Bob "]);
  assert.deepEqual(values("tell Ｂ"), ["tell Bob "]);
  assert.deepEqual(values("permit "), ["permit Bob"]);
  for (const prefix of ["name ", "ask Bob ", "tell Bob draft", "list", "permit bob", "nobody"]) {
    assert.deepEqual(values(prefix), []);
  }
  await bob.command("name 小蓝");
  assert.deepEqual(values("tell 小"), ["tell 小蓝 "]);
  const guest = await session("guest", false);
  assert.equal(guest.complete("ask ").length, 2);
  assert.match(await bob.command("inbox"), /No messages/);
  alice.id = "stale";
  assert.deepEqual(values("ask "), []);
});

for (const change of ["switch", "shutdown"]) {
  test("session " + change + " invalidates an approval already on screen", async t => {
    const { alice, bob } = await setup(t);
    const sending = assert.rejects(alice.tool({ op: "ask", name: "Bob", text: "stale" }), /session changed/);
    await settle();
    assert.equal(alice.dialogs.length, 1);
    if (change === "switch") alice.id = "switched"; else alice.emit("session_shutdown");
    await alice.answer("Allow");
    await sending;
    assert.match(await bob.command("inbox"), /No messages/);
  });
}

test("drafts and open prompts block both new approvals and automatic answers", async t => {
  const { alice, bob, tick } = await setup(t);
  assert.match(await bob.permit(), /Auto-answers/);
  await alice.command("ask Bob status?");
  for (const blocker of ["draft", "prompt"]) {
    if (blocker === "draft") bob.draft = "unsent"; else bob.emit("ui_prompt_start");
    await assert.rejects(bob.tool({ op: "tell", name: "Alice", text: "hi" }), /prompt or draft/);
    assert.match(await bob.command("permit Alice"), /prompt or draft/);
    await tick();
    assert.equal(bob.calls.length, 0);
    if (blocker === "draft") bob.draft = ""; else bob.emit("ui_prompt_end");
  }
  assert.equal(bob.dialogs.length, 2);
  await tick();
  assert.equal(bob.calls.length, 1);
});

test("a child receipt or missing recipient never opens a peer send approval", async t => {
  const { alice, bob } = await setup(t);
  for (const bad of [{ text: "native.pi.123: Run phase 2" }, { id: "native.pi.123" }, { name: "native.pi.123" }]) {
    await assert.rejects(alice.tool({ op: "tell", text: "Run phase 2", ...bad }), /letters/);
  }
  assert.equal(alice.dialogs.length, 0);
  assert.match(await bob.command("inbox"), /No messages/);
});

test("resizing a terminal invalidates an open approval", async t => {
  const { alice, bob } = await setup(t);
  const result = assert.rejects(alice.tool({ op: "ask", name: "Bob", text: "secret" }), /Cancelled/);
  await settle();
  process.stdout.emit("resize");
  await alice.answer("Allow");
  await result;
  assert.match(await bob.command("inbox"), /No messages/);
});

test("a reused provider call ID is scoped to the source entry, not the lifetime of Alice", async t => {
  const { alice, bob } = await setup(t);
  for (const leaf of ["one", "one", "two"]) {
    alice.leaf = leaf;
    const sent = alice.tool({ op: "ask", name: "Bob", text: "status?" });
    await alice.answer("Allow");
    await sent;
  }
  assert.equal((await bob.command("inbox")).split("\n").length, 2);
});

test("a busy database cannot crash polling or undo a revoke; only the interrupted marker retries", async t => {
  const { alice, bob, tick, dbPath } = await setup(t);
  await bob.permit();
  await alice.command("ask Bob first");
  await tick();
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("BEGIN EXCLUSIVE");
    await tick();
    await bob.command("revoke");
    bob.calls[0]("OLD");
    await settle();
  } finally { db.close(); }
  await tick();
  assert.match(await alice.command("sent"), /interrupted/);
  await alice.command("ask Bob second");
  await tick();
  assert.equal(bob.calls.length, 1);
  assert.match(await alice.command("sent"), /delivered/);
});

test("the model-facing tool cannot create a permit", async t => {
  const { alice, bob, tick } = await setup(t);
  await assert.rejects(bob.tool({ op: "permit", name: "Alice", text: "brief" }), /Unknown peer operation/);
  await alice.command("ask Bob status?");
  await tick();
  assert.equal(bob.dialogs.length + bob.calls.length, 0);
});

test("a late answer from a revoked permit is not released by a new one", async t => {
  const { alice, bob, tick } = await setup(t);
  await bob.permit();
  await alice.command("ask Bob first");
  await tick();
  await bob.command("revoke");
  await bob.permit();
  bob.calls[0]("OLD");
  await settle();
  await alice.command("ask Bob second");
  await tick();
  assert.equal(bob.calls.length, 2);
  bob.calls[1]("NEW");
  await settle();
  const sent = (await alice.command("sent")).split("\n");
  assert.match(sent[0], /answered/);
  assert.match(sent[1], /interrupted/);
  const read = row => alice.command("read " + row.split(" ")[0]);
  assert.match(await read(sent[0]), /NEW/);
  assert.doesNotMatch(await read(sent[1]), /OLD/);
});

test("an alias rebound during confirmation receives neither the message nor the permit", async t => {
  const { alice, bob, session } = await setup(t);
  const sending = assert.rejects(alice.tool({ op: "ask", name: "Bob", text: "private" }), /Contact changed/);
  await bob.command("leave");
  const carol = await session("Carol");
  await carol.command("name Bob");
  await alice.answer("Allow");
  await sending;
  for (const s of [bob, carol]) assert.match(await s.command("inbox"), /No messages/);
  const permit = alice.command("permit Bob");
  await alice.answer("brief");
  await carol.command("leave");
  await bob.command("name Bob");
  await alice.answer("Allow");
  assert.match(await permit, /Check \/peer list/);
});
