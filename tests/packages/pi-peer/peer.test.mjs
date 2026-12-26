import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { Mailbox, peekContacts } from "../../../packages/pi-peer/extensions/mailbox.ts";
import peer from "../../../packages/pi-peer/extensions/index.ts";

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "peer-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function open(owner) {
    const box = new Mailbox(dir, owner);
    t.after(() => box.close());
    return box;
  }
  const a = open("a"), b = open("b");
  a.name("Alice");
  b.name("Bob");
  let n = 0;
  const ask = (text = "status?") => a.send(a.lookup("Bob"), "ask", text, "msg" + n++).id;
  return { a, b, dir, ask, open };
}

test("offline mail stays pinned across rename, reuse and sender restart; forks start empty", t => {
  const { a, b, open } = setup(t);
  const bob = a.lookup("bOb");
  assert.throws(() => a.name("ＢＯＢ"), /taken/);
  assert.throws(() => open("b"), /already open/);
  b.close();
  const id = a.send(bob, "ask", "test", "first").id;
  assert.equal(a.send(bob, "ask", "test", "first").id, id);
  assert.throws(() => a.send(bob, "ask", "different", "first"), /Conflicting/);
  a.close();
  const resumed = open("b"), c = open("fork");
  assert.equal(c.self(), undefined);
  assert.equal(resumed.unread(), 1);
  resumed.name("小蓝");
  c.name("Bob");
  assert.equal(c.list("inbox", 1).length, 0);
  assert.throws(() => c.read(id), /Unknown/);
  assert.throws(() => c.respond(id, "spoof"), /open question/);
  assert.throws(() => c.send(bob, "tell", "late", "late"), /changed/);
  assert.equal(resumed.read(id).state, "delivered");
  assert.equal(resumed.unread(), 0);
  resumed.respond(id, "real");
  assert.throws(() => resumed.respond(id), /open question/);
  const sender = open("a");
  assert.equal(sender.unread(), 1);
  assert.equal(sender.read(id).answer, "real");
  assert.equal(sender.read(id).toName, "Bob");
  assert.equal(sender.unread(), 0);
  const note = sender.send(sender.lookup("小蓝"), "tell", "heads up", "note").id;
  resumed.respond(note, "noted");
  assert.equal(sender.get(note).answer, "noted");
  assert.throws(() => resumed.respond(note, "duplicate"), /open question/);
});

test("only a live owner or a saved session keeps a launch alias; reuse never transfers mail", t => {
  const { dir, a, open } = setup(t);
  const fresh = new Mailbox(dir, "fresh", join(dir, "unsaved.jsonl"));
  t.after(() => fresh.close());
  fresh.name("Launch");
  const recipient = a.lookup("Launch");
  const before = a.send(recipient, "tell", "first", "pre").id;
  assert.ok(peekContacts(dir).some(row => row.name === "Launch"));
  assert.throws(() => a.name("launch"), /taken/);
  fresh.close(true); // An extension was unloaded without a replacement. The PID is still live.
  assert.ok(!peekContacts(dir).some(row => row.name === "Launch"));
  assert.throws(() => a.send(recipient, "ask", "late", "post"), /changed/);
  const next = open("next");
  assert.throws(() => next.name("Launch"), /taken/);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 31000);
  next.name("Launch");
  assert.throws(() => next.get(before), /Unknown/);
  const clean = new Mailbox(dir, "clean", join(dir, "unused.jsonl"));
  clean.name("Temp");
  clean.close();
  assert.equal(open("clean").self(), undefined);
});

test("missing unsaved endpoints cannot absorb replies, thread sends or resurrect by path reuse", t => {
  const { dir, a, b } = setup(t);
  const file = join(dir, "reused.jsonl");
  const fresh = new Mailbox(dir, "visitor", file);
  const id = fresh.send(fresh.lookup("Bob"), "ask", "pre-save", "a").id;
  fresh.name("Before");
  fresh.close(true);
  writeFileSync(file, JSON.stringify({ type: "session", id: "another", timestamp: "later" }) + "\n");
  assert.throws(() => a.lookup("Before"), /Unknown/);
  assert.throws(() => b.respond(id, "hello"), /unavailable/);
  assert.throws(() => b.send(b.thread(id), "tell", "update", "orphan"), /unavailable/);
  assert.equal(b.get(id).state, "delivered");
});

test("a pre-chat database upgrades once and replays pending events in commit order", t => {
  const { a, b, open, dir, ask } = setup(t);
  const root = ask();
  a.close();
  b.close();
  const old = new DatabaseSync(join(dir, "mail.db"));
  old.exec("DROP TRIGGER chat_message; DROP TRIGGER chat_result; DROP TABLE chat_events; ALTER TABLE mail DROP COLUMN thread");
  old.close();

  const bob = open("b"), alice = open("a");
  assert.deepEqual(bob.take().map(e => e.mail.id), [root]);
  const progress = bob.send(bob.thread(root), "tell", "looking", "progress").id;
  const follow = bob.send(bob.thread(root), "ask", "which version?", "follow").id;
  alice.respond(follow, "v2");
  bob.respond(root, "cents");
  const events = alice.take();
  assert.deepEqual(events.map(e => [e.mail.id, e.event]), [
    [progress, "message"], [root, "answered"],
  ]);
  alice.close();
  assert.deepEqual(open("a").take(), []);
});

test("threads keep both participants and their original names through leave, reuse and later naming", t => {
  const { a, b, open, ask } = setup(t);
  a.leave();
  const id = ask();
  const target = b.thread(id);
  a.name("AliceAgain");
  b.leave();
  const third = open("c");
  third.name("Bob");
  assert.throws(() => third.thread(id), /Unknown/);
  assert.throws(() => b.send({ ...target, owner: third.owner }, "tell", "wrong", "spoof"), /changed/);
  const clarification = b.send(target, "ask", "units?", "clarify").id;
  assert.equal(a.get(clarification).toName, "(unnamed)");
  assert.equal(a.get(clarification).thread, id);
  assert.throws(() => a.thread(clarification), /original/);
  const note = a.send(a.thread(id), "tell", "checking", "note").id;
  assert.equal(b.get(note).fromName, "(unnamed)");
  assert.equal(third.take().length, 0);
  assert.throws(() => a.send(a.lookup("Bob"), "tell", "checking", "note"), /Conflicting/);
  assert.equal(a.send(a.thread(id), "tell", "checking", "note").id, note);
});

test("inert data, private store, page boundaries, no unannounced alias takeover", t => {
  const { a, b, ask, dir } = setup(t);
  for (const bad of ["Bad Name", "a/../b", "ali\x1bce", "a".repeat(33)]) assert.throws(() => a.name(bad));
  for (const bad of ["", "a\x1b]52;...\x07", "ab\u202eXYZ", "x".repeat(4001)]) assert.throws(() => ask(bad));
  const id = ask("two\nlines");
  b.respond(id);
  assert.equal(a.get(id).state, "declined");
  for (let i = 0; i < 10; i++) ask();
  assert.equal(b.list("inbox", 2)[0].id, id);
  assert.throws(() => b.list("sent", -1), /page/);
  b.leave();
  assert.throws(() => a.lookup("Bob"));
  assert.equal(b.read(id).body, "two\nlines");
  if (process.platform !== "win32") {
    symlinkSync(dir, join(dir, "link"));
    assert.throws(() => new Mailbox(join(dir, "link"), "third"), /private/);
  }
});

test("SIGKILL after durable start releases owner lock, not permission to replay", async t => {
  const { a, b, ask, open, dir } = setup(t);
  const id = ask();
  b.close();
  const url = new URL("../../../packages/pi-peer/extensions/mailbox.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import {Mailbox} from ${JSON.stringify(url)};
    const box = new Mailbox(process.argv[1],"b");
    box.take();
    process.kill(process.pid,"SIGKILL");
  `, dir], { stdio: "inherit" });
  const [code, signal] = await once(child, "exit");
  assert.equal(signal, "SIGKILL", String(code));
  assert.equal(a.get(id).state, "started");
  const resumed = open("b");
  assert.equal(a.get(id).state, "interrupted");
  assert.deepEqual(resumed.take(), []);
});

test("workers never register peer surfaces and RPC/print/untrusted sessions get no peer tool", t => {
  for (const arg of ["--delegation-socket", "--delegation-socket=/tmp/path"]) {
    process.argv.push(arg);
    try { peer({}); } finally { process.argv.pop(); }
  }
  const old = process.env.PI_LARK_WORKER;
  process.env.PI_LARK_WORKER = "1";
  try { peer({}); } finally {
    if (old === undefined) delete process.env.PI_LARK_WORKER; else process.env.PI_LARK_WORKER = old;
  }
  for (const mode of ["print", "rpc", "json", "tui"]) {
    const api = { registerFlag() {}, registerCommand() {}, registerMessageRenderer() {}, on(key, fn) {
      if (key === "session_start") fn({}, { mode, isProjectTrusted: () => false });
    } };
    peer(api);
  }
});
