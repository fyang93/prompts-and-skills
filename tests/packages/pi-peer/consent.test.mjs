import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import peer from "../../../packages/pi-peer/extensions/index.ts";

const settle = () => new Promise(resolve => setImmediate(resolve));

// Real extension and SQLite. Model output and Pi input events are under test control.
async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "peer-turns-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.mock.timers.enable({ apis: ["setInterval"] });
  const opened = [];
  t.after(() => {
    for (const s of opened) s.emit("session_shutdown");
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });

  async function session(id, named = true, entrance) {
    const events = {}, file = join(dir, id + ".jsonl");
    writeFileSync(file, "");
    let tool, handler, seq = 0;
    const s = { id, draft: "", turns: [], notices: [], confirms: [], choices: [], model: { id: "model" } };
    const ctx = {
      mode: "tui", get model() { return s.model; },
      isProjectTrusted: () => !s.untrusted, isIdle: () => !s.busy, hasPendingMessages: () => !!s.queued,
      sessionManager: { getSessionId: () => s.id, getSessionFile: () => file,
        getHeader: () => ({ timestamp: "birth" }), getLeafId: () => s.leaf },
      ui: { setStatus: (_, text) => { s.status = text; }, getEditorText: () => s.draft,
        notify: text => s.notices.push(text),
        async confirm(title, text) { s.confirms.push([title, text]); return s.agree; },
        async select(_, labels) { s.choices.push(labels); return labels.find(l => l.includes(s.choose)); } },
    };
    s.emit = (name, event = {}) => events[name]?.(event, ctx);
    s.command = async args => { await handler(args, ctx); return s.notices.at(-1); };
    s.tool = async (request, key = String(++seq)) => (await tool.execute(key, request)).content[0].text;
    s.start = message => s.emit("message_start", { message });
    s.finish = (text = "done", stopReason = "stop", extra = []) => {
      const message = { role: "assistant", stopReason, content: [{ type: "text", text }, ...extra] };
      s.start(message);
      s.emit("message_end", { message });
      s.busy = false;
      s.emit("agent_settled", { aborted: stopReason === "aborted" });
    };
    s.rows = () => s.turns.at(-1).content.split("\n").slice(1).map(line => JSON.parse(line));
    const on = (name, fn) => { events[name] = fn; };
    const api = { on, events: { on }, registerMessageRenderer(_, render) { s.render = render; }, registerFlag() {}, getFlag: () => s.flag,
      registerTool: value => { tool = value; },
      sendMessage(input, options) {
        assert.equal(input.display, true);
        assert.deepEqual(options, { triggerTurn: true, deliverAs: "followUp" });
        s.turns.push(input);
        if (!s.drop) {
          s.busy = true;
          s.start({ role: "custom", ...input });
        }
      },
      registerCommand(_, value) { handler = value.handler; s.complete = value.getArgumentCompletions; } };
    const old = process.env.PI_SESSION_ENTRY;
    if (entrance) process.env.PI_SESSION_ENTRY = "managed";
    try { peer(api); } finally {
      if (old === undefined) delete process.env.PI_SESSION_ENTRY; else process.env.PI_SESSION_ENTRY = old;
    }
    if (entrance) s.emit("pi:session-entry", { ctx, current: entrance });
    else s.emit("session_start", { reason: "startup" });
    opened.push(s);
    if (named) await s.command("name " + id);
    return s;
  }
  const tick = async () => { t.mock.timers.tick(1000); await settle(); };
  return { a: await session("first", false), b: await session("main"), session, tick,
    lock() { const db = new DatabaseSync(join(dir, "pi-peer", "mail.db")); db.exec("BEGIN IMMEDIATE"); return db; } };
}

for (const op of ["ask", "tell"]) {
  test(op + " from unnamed caller: one regular run each way, no reply loop", async t => {
    const { a, b, tick } = await setup(t);
    const id = (await a.tool({ op, name: "main", text: "status?" })).split(" ")[0];
    await tick();
    assert.equal(b.turns.length, 1);
    assert.equal(b.rows()[0].replyTo, id);
    assert.match(b.rows()[0].from, /^\(unnamed\)#/);
    b.finish("running", "stop", [{ type: "text", text: "internal", textSignature: '{"phase":"commentary"}' }]);
    await tick();
    assert.equal(a.rows()[0].text, "running");
    assert.equal(a.rows()[0].kind, "reply");
    await assert.rejects(a.tool({ op: "ask", name: "main", text: "again" }), /replyTo/);
    await assert.rejects(a.tool({ op: "reply", id, text: "again" }), /replyTo/);
    a.finish("reported");
    await tick(); await tick();
    assert.equal(a.turns.length + b.turns.length, 2);
    assert.equal(a.confirms.length + b.confirms.length, 0);
    assert.doesNotMatch(await b.command("list"), /unnamed|first/);
  });
}

test("progress and reverse clarification return to the right request without a new conversation", async t => {
  const { a, b, tick, session } = await setup(t);
  const c = await session("other");
  await a.command("ask main refund units?");
  await tick();
  const [{ thread, replyTo }] = b.rows();
  await assert.rejects(c.tool({ op: "ask", thread, text: "wrong" }), /Unknown/);
  await b.tool({ op: "tell", thread, text: "checking" });
  await tick();
  assert.equal(a.rows()[0].kind, "progress");
  a.finish("not a reply");
  await b.tool({ op: "ask", thread, text: "which version?" });
  b.finish("waiting");
  await tick();
  assert.match(await a.command("sent"), /waiting/);
  assert.equal(a.rows()[0].kind, "clarify");
  await assert.rejects(a.tool({ op: "ask", thread, text: "clarify again" }), /clarify/);
  a.finish("v2");
  await tick();
  assert.equal(b.rows()[0].replyTo, replyTo);
  assert.equal(b.rows()[0].text, "v2");
  assert.equal(b.rows()[0].original, "refund units?");
  b.finish("cents");
  await tick();
  assert.equal(a.rows()[0].text, "cents");
  a.finish("reported");
  await tick();
  assert.equal(b.turns.length, 2);
});

test("3 + 2 across senders and drafts: no splits, broadcasts, stale carryover or detours", async t => {
  const { a, b, session, tick } = await setup(t);
  const c = await session("Carol");
  b.busy = true;
  await a.command("ask main first");
  await c.command("tell main second");
  await a.command("ask main third");
  await tick();
  b.busy = false;
  b.emit("ui_prompt_start"); await tick(); b.emit("ui_prompt_end");
  b.queued = true; await tick(); b.queued = false;
  b.draft = "typing"; await tick(); b.draft = "";
  assert.equal(b.turns.length, 0);
  await tick();
  assert.deepEqual(b.rows().map(r => r.text), ["first", "second", "third"]);
  const first = b.rows();
  await a.command("ask main fourth");
  await c.command("tell main fifth");
  await tick();
  assert.equal(b.turns.length, 1);
  await assert.rejects(b.tool({ op: "reply", text: "guess" }), /replyTo/);
  const newer = (await c.command("sent")).split(" ")[0];
  await assert.rejects(b.tool({ op: "reply", id: newer, text: "unseen" }), /replyTo/);
  for (const r of first) await b.tool({ op: "reply", id: r.replyTo, text: "for " + r.text });
  b.finish("private joint summary");
  await tick();
  assert.deepEqual(a.rows().map(r => r.text), ["for first", "for third"]);
  assert.deepEqual(c.rows().map(r => r.text), ["for second"]);
  assert.deepEqual(b.rows().map(r => r.text), ["fourth", "fifth"]);
  await assert.rejects(b.tool({ op: "reply", id: first[0].id, text: "again" }), /replyTo/);
  b.finish("do not broadcast this");
  await tick(); await tick();
  assert.equal(b.turns.length, 2);
  assert.match(await a.command("sent"), /interrupted/);
  assert.doesNotMatch(await c.command("read " + newer), /broadcast|private/);
});

test("a delayed handoff and a slow settlement handler cannot lose a result", async t => {
  const { a, b, tick } = await setup(t);
  b.drop = true;
  await a.command("ask main slow");
  await tick(); await tick();
  assert.equal(b.turns.length, 1);
  b.start({ role: "custom", ...b.turns[0] });
  const message = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "FINAL" }] };
  b.start(message);
  b.emit("message_end", { message });
  await a.command("tell main later");
  await tick(); await tick();
  assert.equal(b.turns.length, 1);
  b.emit("agent_settled");
  await tick();
  assert.equal(b.turns.length, 2);
  assert.equal(a.rows()[0].text, "FINAL");
});

test("a slow preceding agent_settled listener blocks the next batch even while the host reports idle", async t => {
  const { a, b, tick } = await setup(t);
  b.emit("agent_start");
  await a.command("ask main pending");
  await tick(); await tick();
  assert.equal(b.turns.length, 0);
  b.emit("agent_settled");
  await tick();
  assert.equal(b.turns.length, 1);
});

test("a clarification can still be answered manually after interruption", async t => {
  const { a, b, tick } = await setup(t);
  await a.command("ask main which units?");
  await tick();
  const [root] = b.rows();
  await b.tool({ op: "ask", thread: root.thread, text: "which version?" });
  b.finish();
  await tick();
  const id = a.rows()[0].id;
  a.finish("partial", "aborted");
  await tick();
  assert.match(await a.command("sent"), /waiting/);
  b.finish("no answer yet");
  assert.match(await a.command("reply " + id + " v2"), /answered/);
  await tick();
  assert.equal(b.rows()[0].replyTo, root.id);
  assert.equal(b.rows()[0].text, "v2");
  b.finish("cents");
  await tick();
  assert.equal(a.rows()[0].text, "cents");
  assert.match(await a.command("reply " + id + " duplicate"), /Not an open/);
});

test("display is the exact model input, including Markdown and escapes", async t => {
  const { a, b, tick } = await setup(t);
  const body = 'check "__init__.py" and C:\\tmp *x*\n脚本';
  await a.tool({ op: "tell", name: "main", text: body });
  await tick();
  const [message] = b.turns;
  const rendered = b.render(message).render(500).map(line => line.trim()).join("\n");
  assert.equal(rendered, message.content);
  assert.equal(b.rows()[0].text, body);
});

test("a queued managed input after local work binds its own one-use return address", async t => {
  const { session, b, tick } = await setup(t);
  const controller = new AbortController(), auth = [], deliveries = [];
  let available = true;
  const remote = await session("managed", false, () => {
    assert.ok(available);
    return { input: "ask main status", signal: controller.signal, async authorize(preview) { auth.push(preview); },
      defer: () => async text => { deliveries.push(text); } };
  });
  remote.emit("before_agent_start", { messageType: "user" });
  remote.start({ role: "user", content: "local" });
  remote.start({ role: "custom", customType: "memory", content: "context" });
  await remote.tool({ op: "list" });
  assert.equal(auth.length, 0);
  remote.start({ role: "assistant" });
  remote.start({ role: "custom", customType: "managed-input", content: "admin" });
  await remote.tool({ op: "ask", name: "main", text: "status" });
  assert.deepEqual(auth, [undefined]);
  remote.finish("sent");
  available = false;
  await tick();
  await b.tool({ op: "tell", thread: b.rows()[0].thread, text: "progress" });
  await tick();
  remote.finish("local-only");
  assert.deepEqual(deliveries, []);
  b.finish("answer");
  await tick(); await tick();
  assert.deepEqual(deliveries, ["answer"]);
  assert.equal(remote.turns.length, 1);
});

test("steering or a queued prompt cannot leak its answer to a peer", async t => {
  const { a, b, tick } = await setup(t);
  const id = (await a.tool({ op: "ask", name: "main", text: "queued" })).split(" ")[0];
  await tick();
  b.start({ role: "assistant" });
  b.start({ role: "user", content: "private request" });
  b.finish("secret answer");
  await tick();
  assert.match(await a.command("sent"), /interrupted/);
  assert.doesNotMatch(await a.command("read " + id), /secret/);
  assert.doesNotMatch(a.turns[0].content, /secret/);
});

for (const reason of ["aborted", "length", "error", "toolUse"]) {
  test("never forward incomplete output: " + reason, async t => {
    const { a, b, tick } = await setup(t);
    await a.command("ask main status");
    await tick();
    b.finish("internal details", reason);
    await tick(); await tick();
    assert.match(await a.command("sent"), /interrupted/);
    assert.equal(b.turns.length, 1);
    assert.doesNotMatch(a.turns[0].content, /internal/);
  });
}

test("locked reply storage retries only the write; restart never repeats work", async t => {
  const { a, b, session, lock, tick } = await setup(t);
  const id = (await a.tool({ op: "tell", name: "main", text: "test" })).split(" ")[0];
  await tick();
  const db = lock();
  try { b.finish("completed"); await tick(); }
  finally { db.close(); }
  await tick(); await tick();
  assert.equal(b.turns.length, 1);
  assert.match(await a.command("read " + id), /completed/);
  b.emit("session_shutdown");
  const resumed = await session("main", false);
  await tick();
  assert.equal(resumed.turns.length, 0);
  assert.equal(a.turns.length, 1);
});

test("offline delivery survives alias changes, startup contention and duplicate calls", async t => {
  const { a, b, session, tick, lock } = await setup(t);
  b.emit("session_shutdown");
  const request = { op: "ask", name: "main", text: "old" };
  const first = await a.tool(request, "same");
  assert.equal(await a.tool(request, "same"), first);
  const db = lock();
  let resumed;
  try { resumed = await session("main", false); }
  finally { db.close(); }
  await tick();
  resumed.draft = "busy";
  await resumed.command("name other");
  const replacement = await session("replacement", false);
  await replacement.command("name main");
  resumed.draft = "";
  await tick();
  assert.equal(replacement.turns.length, 0);
  assert.deepEqual(resumed.rows().map(r => r.text), ["old"]);
  resumed.finish("confirmed");
  await tick();
  assert.equal(a.rows()[0].text, "confirmed");
});

test("names are cancellable, completion never offers control commands or modifies text", async t => {
  const { a, b } = await setup(t);
  await assert.rejects(a.tool({ op: "name", name: "guest" }), /Cancelled/);
  assert.equal(a.status, undefined);
  a.agree = true;
  await a.tool({ op: "name", name: "guest" });
  assert.equal(a.status, "😎 guest");
  assert.equal(b.status, "😎 main");
  assert.deepEqual(b.complete("na").map(r => r.value), ["name "]);
  assert.deepEqual(b.complete("ask gu").map(r => r.value), ["ask guest "]);
  assert.equal(b.complete("tell guest draft"), null);
  const options = a.complete("").map(r => r.value.trim());
  assert.deepEqual(options, ["list", "name", "leave", "tell", "ask", "inbox", "sent", "read", "reply", "decline", "help"]);
  for (const op of ["allow", "permit", "revoke", "auto", "handle", "wait"])
    await assert.rejects(a.tool({ op }), /Unknown peer operation/);
});
