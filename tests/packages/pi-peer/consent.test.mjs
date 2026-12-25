import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import peer from "../../../packages/pi-peer/extensions/index.ts";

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
  async function session(id) {
    const file = join(dir, id + ".jsonl"), events = {}, dialogs = [], calls = [];
    writeFileSync(file, "");
    let tool, handler, note;
    const s = { id, draft: "", dialogs, calls };
    // Pi brackets every dialog with prompt events; each stays open until a test answers it.
    const dialog = async () => {
      const wait = Promise.withResolvers();
      dialogs.push(wait.resolve);
      s.emit("ui_prompt_start");
      try { return await wait.promise; } finally { s.emit("ui_prompt_end"); }
    };
    const ctx = {
      mode: "tui", model: { id: "test", provider: "fixture" },
      isProjectTrusted: () => true, isIdle: () => true, hasPendingMessages: () => false,
      sessionManager: { getSessionId: () => s.id, getSessionFile: () => file,
        getHeader: () => ({ timestamp: "birth" }), getLeafId: () => s.leaf },
      ui: { select: dialog, editor: dialog, setStatus() {}, getEditorText: () => s.draft,
        notify: text => { note = text; } },
      modelRegistry: { complete() {
        const wait = Promise.withResolvers();
        calls.push(text => wait.resolve({ stopReason: "stop", content: [{ type: "text", text }] }));
        return wait.promise;
      } },
    };
    s.emit = name => events[name]?.({}, ctx);
    s.command = async args => { await handler(args, ctx); return note; };
    s.tool = request => tool.execute("call", request);
    s.answer = async value => { await settle(); dialogs.at(-1)(value); await settle(); };
    s.permit = async () => {
      const done = s.command("permit Alice");
      await s.answer("brief");
      await s.answer("Allow");
      return done;
    };
    peer({ on: (name, fn) => { events[name] = fn; }, registerTool: value => { tool = value; },
      registerCommand: (_, value) => { handler = value.handler; }, appendUsage() {} });
    s.emit("session_start");
    opened.push(s);
    await s.command("name " + id);
    return s;
  }
  const tick = async () => { t.mock.timers.tick(1000); await settle(); };
  return { alice: await session("Alice"), bob: await session("Bob"), session, tick,
    dbPath: join(dir, "agent", "pi-peer", "mail.db") };
}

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
