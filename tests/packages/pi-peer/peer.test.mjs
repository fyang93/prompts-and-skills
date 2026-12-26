import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { Mailbox } from "../../../packages/pi-peer/extensions/mailbox.ts";
import peer from "../../../packages/pi-peer/extensions/index.ts";

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "peer-check-"));
  const boxes = [];
  t.after(() => {
    for (const box of boxes) box.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function open(owner) {
    const box = new Mailbox(dir, owner);
    boxes.push(box);
    return box;
  }
  const a = open("a"), b = open("b");
  a.name("Alice");
  b.name("Bob");
  let n = 0;
  const ask = (text = "status?") => a.send(a.lookup("Bob"), "ask", text, "msg" + n++).id;
  return { a, b, dir, ask, open };
}

test("online only: accepted mail and answers stay pinned through restart, conflict and reuse", t => {
  const { a, b, open } = setup(t);
  const bob = a.lookup("bOb");
  assert.throws(() => a.name("ＢＯＢ"), /taken/);
  assert.throws(() => open("b"), /already open/);
  const id = a.send(bob, "ask", "test", "first").id;
  b.close();
  assert.deepEqual(a.contacts().map(c => c.name), ["Alice"]);
  assert.throws(() => a.lookup("Bob"), /offline/);
  assert.throws(() => a.send(bob, "ask", "new", "another"), /changed/);
  assert.throws(() => a.send(a.thread(id), "ask", "follow up", "follow"), /offline/);
  assert.equal(a.send(bob, "ask", "test", "first").id, id);
  assert.throws(() => a.send(bob, "ask", "different", "first"), /Conflicting/);
  a.close();
  const c = open("fork");
  assert.equal(c.self(), undefined);
  c.name("Bob");
  const resumed = open("b");
  assert.match(resumed.notice, /Bob already taken/);
  assert.equal(resumed.self(), undefined);
  assert.deepEqual(c.take(), []);
  assert.throws(() => c.get(id), /Unknown/);
  assert.throws(() => c.respond(id, "spoof"), /open request/);
  assert.deepEqual(resumed.take().map(r => r.mail.id), [id]);
  resumed.respond(id, "real");
  assert.throws(() => resumed.respond(id, "duplicate"), /open request/);
  c.name("Alice");
  const sender = open("a");
  assert.match(sender.notice, /Alice already taken/);
  assert.deepEqual(c.take(), []);
  assert.deepEqual(sender.take().map(r => r.mail.answer), ["real"]);
  assert.equal(sender.get(id).toName, "Bob");
  assert.deepEqual(sender.take(), []);
  resumed.close();
  assert.equal(open("b").self().name, "Bob");
  sender.leave();
  sender.close();
  c.close();
  assert.equal(open("a").self(), undefined);
});

test("explicit launch name overrides a conflict without a false anonymous warning", t => {
  const { a, b, dir } = setup(t);
  b.close();
  a.name("Bob");
  const resumed = new Mailbox(dir, "b", "New");
  try {
    assert.equal(resumed.notice, undefined);
    assert.equal(a.lookup("New").owner, "b");
  } finally { resumed.close(); }
});

test("reload preserves the name but stale lookups cannot address a new registration", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { a, b, open, dir } = setup(t);
  const before = a.lookup("Bob");
  const db = new DatabaseSync(join(dir, "mail.db"));
  db.exec("BEGIN IMMEDIATE");
  try { b.close(true); } finally { db.close(); }
  assert.throws(() => a.lookup("Bob"), /offline/);
  assert.throws(() => a.name("bob"), /taken/);
  const resumed = open("b");
  assert.equal(resumed.self().name, "Bob");
  assert.throws(() => a.send(before, "ask", "old", "old"), /changed/);
  resumed.close(true);
  t.mock.timers.tick(31_000);
  a.name("Bob"); // Extension disabled rather than reloaded.
});

test("crash during the reload handoff frees the name immediately", async t => {
  const { a, b, dir } = setup(t);
  b.close();
  const url = new URL("../../../packages/pi-peer/extensions/mailbox.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import {Mailbox} from ${JSON.stringify(url)};
    const box = new Mailbox(process.argv[1], "b");
    box.close(true);
    process.kill(process.pid, "SIGKILL");
  `, dir], { stdio: "inherit" });
  assert.equal((await once(child, "exit"))[1], "SIGKILL");
  a.name("Bob");
  assert.equal(a.self().name, "Bob");
});

test("two live processes racing for a released name have exactly one winner", { timeout: 8000 }, async t => {
  const { a, b, dir } = setup(t);
  b.close();
  const url = new URL("../../../packages/pi-peer/extensions/mailbox.ts", import.meta.url).href;
  const children = ["x", "y"].map(owner => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", `
      import {Mailbox} from ${JSON.stringify(url)};
      const box = new Mailbox(process.argv[1], process.argv[2]);
      process.on("message", () => {
        try { box.name("Bob"); process.send("won"); }
        catch (e) { process.send(e.message); }
      });
      process.send("ready");
    `, dir, owner], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
    t.after(() => child.kill());
    return child;
  });
  await Promise.all(children.map(c => once(c, "message")));
  const results = await Promise.all(children.map(c => {
    const result = once(c, "message");
    c.send("go");
    return result.then(([r]) => r);
  }));
  assert.deepEqual([...results].sort(), ["Peer name already taken.", "won"]);
  assert.equal(a.lookup("Bob").owner, ["x", "y"][results.indexOf("won")]);
});

test("a pre-chat database upgrades once and replays pending events in commit order", t => {
  const { a, b, open, dir, ask } = setup(t);
  const root = ask();
  a.close();
  b.close();
  const old = new DatabaseSync(join(dir, "mail.db"));
  old.exec(`DROP TRIGGER chat_message; DROP TRIGGER chat_result; DROP TABLE chat_events;
    ALTER TABLE mail DROP COLUMN thread; DROP INDEX clarification; ALTER TABLE mail DROP COLUMN parent;
    ALTER TABLE mail ADD COLUMN opened INTEGER DEFAULT 0; ALTER TABLE mail ADD COLUMN updated INTEGER DEFAULT 0;`);
  old.close();

  const bob = open("b"), alice = open("a");
  assert.deepEqual(bob.take().map(e => e.mail.id), [root]);
  const progress = bob.send(bob.thread(root), "tell", "looking", "progress").id;
  const follow = bob.send(bob.thread(root), "ask", "which version?", "follow").id;
  const events = alice.take();
  assert.deepEqual(events.map(e => e.mail.id), [progress, follow]);
  alice.respond(follow, "v2");
  bob.respond(root, "cents");
  assert.deepEqual(alice.take().map(e => [e.mail.id, e.event]), [[root, "answered"]]);
  alice.close();
  assert.deepEqual(open("a").take(), []);
});

test("0.5 migration keeps queued clarifications, does not replay and only lists live names", t => {
  const { dir, open, a, b, ask } = setup(t);
  const id = ask();
  b.take();
  const q = b.send(b.thread(id), "ask", "units?", "q", id).id;
  a.close();
  b.close();
  // Recreate the old relation and key semantics around real pending work.
  const db = new DatabaseSync(join(dir, "mail.db"));
  db.exec(`CREATE TABLE clarifications(id TEXT PRIMARY KEY, parent TEXT NOT NULL UNIQUE);
    INSERT INTO clarifications SELECT id,parent FROM mail WHERE parent IS NOT NULL;
    CREATE TABLE transient(owner TEXT PRIMARY KEY, file TEXT, reserved INTEGER DEFAULT 0);
    DROP INDEX clarification; ALTER TABLE mail DROP COLUMN parent;
    UPDATE contacts SET key=lower(name);`);
  db.close();

  const sender = open("a");
  assert.deepEqual(sender.contacts().map(c => c.name), ["Alice"]);
  assert.equal(sender.take()[0].clarification, true);
  sender.respond(q, "cents");
  const receiver = open("b");
  assert.deepEqual(receiver.take().map(r => r.target.id), [id]);
  receiver.respond(id, "42");
  assert.deepEqual(sender.take().map(r => r.mail.answer), ["42"]);
  sender.close();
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

test("inert data, private store, no unannounced alias takeover", t => {
  const { a, b, ask, dir } = setup(t);
  for (const bad of ["Bad Name", "a/../b", "ali\x1bce", "a".repeat(33)]) assert.throws(() => a.name(bad));
  for (const bad of ["", "a\x1b]52;...\x07", "ab\u202eXYZ", "x".repeat(4001)]) assert.throws(() => ask(bad));
  const id = ask("two\nlines");
  assert.equal(b.take()[0].mail.body, "two\nlines");
  b.leave();
  assert.throws(() => a.lookup("Bob"));
  assert.equal(b.get(id).body, "two\nlines");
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
  assert.deepEqual(a.contacts().map(c => c.name), ["Alice"]);
  a.name("Bob");
  const resumed = open("b");
  assert.match(resumed.notice, /Bob already taken/);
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
