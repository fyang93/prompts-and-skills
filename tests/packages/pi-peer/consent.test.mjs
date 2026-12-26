import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import peer from "../../../packages/pi-peer/extensions/index.ts";

const theme = { fg: (_, s) => s, bold: s => s };
const lines = view => view.render(500).map(line => line.trimEnd()).join("\n");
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
    s.mail = (id) => {
      const db = new DatabaseSync(join(dir, "pi-peer", "mail.db"), { readOnly: true });
      try { return db.prepare("SELECT * FROM mail WHERE id=?").get(id); }
      finally { db.close(); }
    };
    s.display = (message = s.turns.at(-1), expanded = false) =>
      lines(s.render(message, { expanded, outputPad: 0 }, theme));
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
      registerTool: value => { s.definition = tool = value; },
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
    assert.doesNotMatch(await b.command(""), /unnamed|first/);
  });
}

test("progress and reverse clarification return to the right request without a new conversation", async t => {
  const { a, b, tick, session } = await setup(t);
  const c = await session("other");
  await a.tool({ op: "ask", name: "main", text: "refund units?" });
  await tick();
  const [{ thread, replyTo }] = b.rows();
  await assert.rejects(c.tool({ op: "ask", thread, text: "wrong" }), /Unknown/);
  await b.tool({ op: "tell", thread, text: "checking" });
  await tick();
  assert.equal(a.rows()[0].kind, "progress");
  assert.equal(a.display(), "[peer] main reports progress\nchecking");
  a.finish("not a reply");
  await b.tool({ op: "ask", thread, text: "which version?" });
  b.finish("waiting");
  await tick();
  assert.equal(a.mail(replyTo).state, "waiting");
  assert.equal(a.rows()[0].kind, "clarify");
  assert.equal(a.display(), "[peer] main follows up\nwhich version?");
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
  await a.tool({ op: "ask", name: "main", text: "first" });
  await c.tool({ op: "tell", name: "main", text: "second" });
  await a.tool({ op: "ask", name: "main", text: "third" });
  await tick();
  b.busy = false;
  b.emit("ui_prompt_start"); await tick(); b.emit("ui_prompt_end");
  b.queued = true; await tick(); b.queued = false;
  b.draft = "typing"; await tick(); b.draft = "";
  assert.equal(b.turns.length, 0);
  await tick();
  assert.deepEqual(b.rows().map(r => r.text), ["first", "second", "third"]);
  const first = b.rows();
  assert.equal(b.display(), `[peer] unnamed peer #${first[0].from.slice(-8)} asks
first

[peer] Carol says
second

[peer] unnamed peer #${first[2].from.slice(-8)} asks
third`);
  await a.tool({ op: "ask", name: "main", text: "fourth" });
  const newer = (await c.tool({ op: "tell", name: "main", text: "fifth" })).split(" ")[0];
  await tick();
  assert.equal(b.turns.length, 1);
  await assert.rejects(b.tool({ op: "reply", text: "guess" }), /replyTo/);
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
  assert.equal(c.mail(newer).state, "interrupted");
  assert.equal(c.mail(newer).answer, null);
});

test("a delayed handoff and a slow settlement handler cannot lose a result", async t => {
  const { a, b, tick } = await setup(t);
  b.drop = true;
  await a.tool({ op: "ask", name: "main", text: "slow" });
  await tick(); await tick();
  assert.equal(b.turns.length, 1);
  b.start({ role: "custom", ...b.turns[0] });
  const message = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "FINAL" }] };
  b.start(message);
  b.emit("message_end", { message });
  await a.tool({ op: "tell", name: "main", text: "later" });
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
  await a.tool({ op: "ask", name: "main", text: "pending" });
  await tick(); await tick();
  assert.equal(b.turns.length, 0);
  b.emit("agent_settled");
  await tick();
  assert.equal(b.turns.length, 1);
});

test("a clarification can still be answered manually after interruption", async t => {
  const { a, b, tick } = await setup(t);
  await a.tool({ op: "ask", name: "main", text: "which units?" });
  await tick();
  const [root] = b.rows();
  await b.tool({ op: "ask", thread: root.thread, text: "which version?" });
  b.finish();
  await tick();
  const id = a.rows()[0].id;
  a.finish("partial", "aborted");
  await tick();
  assert.equal(a.mail(root.id).state, "waiting");
  b.finish("no answer yet");
  assert.match(await a.tool({ op: "reply", id, text: "v2" }), /answered/);
  await tick();
  assert.equal(b.rows()[0].replyTo, root.id);
  assert.equal(b.rows()[0].text, "v2");
  b.finish("cents");
  await tick();
  assert.equal(a.rows()[0].text, "cents");
  a.finish("reported");
  await assert.rejects(a.tool({ op: "reply", id, text: "duplicate" }), /Not an open/);
});

test("peer view keeps literal bodies, with routing and full input only on expansion", async t => {
  const { a, b, tick } = await setup(t);
  const body = 'check "__init__.py" and C:\\tmp *x*\n脚本';
  const tell = { op: "tell", name: "main", text: body };
  const sent = await a.definition.execute("send", tell);
  assert.equal(render(a, tell, sent), "[peer] tell main\n" + body);
  await tick();
  const [message] = b.turns;
  assert.equal(b.display(), "[peer] unnamed peer #" + b.rows()[0].from.slice(-8) + " says\n" + body);
  assert.equal(b.display(message, true), message.content);
  assert.equal(b.rows()[0].text, body);
  b.finish("收到");
  await tick();
  assert.equal(a.display(), "[peer] main replies\n收到");
  assert.equal(a.display({ content: "[peer] old\nnot json" }), "[peer] old\nnot json");
  assert.equal(a.display({ content: [{ type: "text", text: a.turns.at(-1).content }] }), "[peer] main replies\n收到");
  assert.equal(a.display({ content: "\x1b[31mred\x1b[0m" }), "red");
});

function render(s, args, result, expanded = false, isError = false, isPartial = false) {
  // Pi shares state between the two render slots, but not the context object.
  const context = { args, state: {}, outputPad: 0, expanded, isError, isPartial };
  const header = s.definition.renderCall(args, theme, { ...context });
  if (!result) return lines(header);
  const body = s.definition.renderResult(result, context, theme, { ...context });
  return [lines(header), lines(body)].filter(Boolean).join("\n");
}

test("outgoing view shows the actual destination, not a delivery receipt; errors stay visible", async t => {
  const { a, b, tick } = await setup(t);
  const ask = { op: "ask", name: "MAIN", text: "请回复收到" };
  const sent = await a.definition.execute("send", ask);
  assert.equal(render(a, ask, sent), "[peer] ask main\n请回复收到");
  assert.match(render(a, ask, sent, true), /delivered · thread/);
  await tick();
  const [{ from, replyTo }] = b.rows();
  const reply = { op: "reply", id: replyTo, text: "收到" };
  const result = await b.definition.execute("reply", reply);
  assert.equal(render(b, reply, result), "[peer] reply to unnamed peer #" + from.slice(-8) + "\n收到");
  assert.equal(render(a, ask, { content: [{ type: "text", text: "offline" }] }, false, true),
    "[peer] · ask\noffline");
});

test("the UI never infers delivery or the recipient from tool output text", async t => {
  const { a } = await setup(t);
  const receipt = "Message answered → Alice#12345678";
  const result = { details: {}, content: [{ type: "text", text: receipt }] };
  assert.equal(render(a, { op: "reply", text: "hi" }, result), "[peer] · reply\n" + receipt);
  assert.equal(render(a, { op: "list" }, result), "[peer] · list\n" + receipt);
});

test("outgoing calls remain visible before a result and if the result never arrives", async t => {
  const { a } = await setup(t);
  for (const op of ["ask", "tell", "reply"]) {
    const args = { op, text: "hello" };
    for (const partial of [true, false]) {
      assert.equal(render(a, args, undefined, false, false, partial), "[peer] · " + op);
      assert.match(render(a, args, undefined, true, false, partial), /hello/);
    }
  }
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
  assert.equal(a.mail(id).state, "interrupted");
  assert.equal(a.mail(id).answer, null);
  assert.doesNotMatch(a.turns[0].content, /secret/);
});

for (const reason of ["aborted", "length", "error", "toolUse"]) {
  test("never forward incomplete output: " + reason, async t => {
    const { a, b, tick } = await setup(t);
    await a.tool({ op: "ask", name: "main", text: "status" });
    await tick();
    b.finish("internal details", reason);
    await tick(); await tick();
    assert.equal(a.rows()[0].kind, "interrupted");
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
  assert.equal(a.mail(id).answer, "completed");
  b.emit("session_shutdown");
  const resumed = await session("main", false);
  await tick();
  assert.equal(resumed.turns.length, 0);
  assert.equal(a.turns.length, 1);
});

test("accepted delivery survives alias changes, startup contention and duplicate calls", async t => {
  const { a, b, session, tick, lock } = await setup(t);
  const request = { op: "ask", name: "main", text: "old" };
  const first = await a.tool(request, "same");
  assert.equal(await a.tool(request, "same"), first);
  b.emit("session_shutdown");
  await assert.rejects(a.tool(request, "new"), /offline/);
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
  assert.equal(b.complete("ask gu"), null);
  assert.equal(b.complete("tell guest draft"), null);
  const options = a.complete("").map(r => r.value.trim());
  assert.deepEqual(options, ["name", "leave"]);
  const help = await a.command("?");
  assert.deepEqual(help.match(/\/peer[^—]+/g).map(s => s.trim()), ["/peer", "/peer name <alias>", "/peer leave"]);
  for (const op of ["list", "tell main hello", "ask main hello", "inbox", "sent", "read", "reply", "decline", "help", "clean"])
    assert.equal(await a.command(op), help);
  assert.match(await a.command(""), /main#/);
  for (const op of ["inbox", "sent", "read", "decline", "allow", "permit", "revoke", "auto", "handle", "wait"])
    await assert.rejects(a.tool({ op }), /Unknown peer operation/);
});
