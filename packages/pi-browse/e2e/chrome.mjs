import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { isolated, launch, prepare, until } from "../bench/chrome.mjs";
import { request } from "../native/client.mjs";

test("real signed-in Chrome: preserve drafts, inspect one failed POST, fail closed across changes", async t => {
  const home = mkdtempSync("/tmp/browse-e2e-");
  const env = isolated(home);
  process.env.PI_BROWSE_DIR = env.PI_BROWSE_DIR;
  const posts = [];
  const server = createServer(async (req, res) => {
    if (req.url.startsWith("/save")) {
      let body = "";
      for await (const chunk of req) body += chunk;
      posts.push([req.headers.cookie, body]);
      res.writeHead(422).end();
      return;
    }
    res.setHeader("Set-Cookie", "signed_in=1; HttpOnly; Path=/");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<title>Draft ${req.url}</title>
      <form onsubmit="event.preventDefault()"><label>Notes <input id="notes"></label><label>City <input id="city"></label>
      <button onclick="fetch('/save?private=redact',{method:'POST',body:notes.value+':'+city.value})">Save</button></form>`);
  }).listen(0, "127.0.0.1");
  let chrome;
  t.after(async () => {
    await chrome?.close();
    server.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 4 });
  });
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const { extension } = await prepare("browse", env);
  chrome = await launch(env, extension);
  const first = await chrome.open(base + "/one");
  const second = await chrome.open(base + "/two");
  await chrome.evaluate(first, "notes.value = 'unsaved'");
  await chrome.evaluate(second, "notes.value = 'other work'");
  const call = (op, tab, args, session = "one") => request({ op, tab, session, ...args });
  const list = async (match, session) => (await call("tabs", undefined, { match }, session)).split(" ")[0];
  await until(async () => /^\d+-/.test(await list("/one").catch(() => "")), "native connection");
  const tab = await list("/one");
  const other = await list("/two", "two");
  await assert.rejects(call("see", tab, {}, "two"));
  const [a, b] = await Promise.all([call("see", tab), call("see", other, {}, "two")]);
  assert.match(a, /unsaved/);
  assert.match(b, /other work/);
  const ref = (snapshot, label) => {
    const line = snapshot.split("\n").find(s => s.includes(label) && s.includes("[r"));
    assert.ok(line, snapshot);
    return line.match(/\[(r\d+)\]/)?.[1] ?? assert.fail(line);
  };
  const same = await list("/one", "two");
  const old = await call("see", same, {}, "two");
  await call("fill", tab, { ref: ref(a, "City"), value: "Oslo" });
  await assert.rejects(call("fill", same, { ref: ref(old, "City"), value: "Helsinki" }, "two"));
  const submitOld = () => call("click", same, { ref: ref(old, "Save") }, "two");
  assert.equal(await call("see", same, { match: "not-found" }, "two"), "(no match)");
  await assert.rejects(submitOld());
  const saveOnly = await call("see", same, { match: "Save" }, "two");
  await assert.rejects(call("click", same, { ref: ref(saveOnly, "Save") }, "two"));
  const updated = await call("see", tab);
  await chrome.evaluate(first, "notes.value = 'human edit'");
  await assert.rejects(call("click", tab, { ref: ref(updated, "Save") }));
  assert.equal(await chrome.evaluate(first, "notes.value"), "human edit");
  assert.equal(posts.length, 0);

  // Fresh observation + our own verified fill must not require an extra read.
  await chrome.evaluate(first, "notes.value = 'unsaved'");
  const freshDraft = await call("see", tab);
  await call("fill", tab, { ref: ref(freshDraft, "City"), value: "Paris" });
  await call("click", tab, { ref: ref(freshDraft, "Save") });
  await until(async () => (await call("net", tab)).includes("POST 422"), "fetch evidence");
  assert.doesNotMatch(await call("net", tab), /private|redact/);
  assert.doesNotMatch(await call("net", other, {}, "two"), /422/);
  const newcomer = await list("/one", "three");
  await assert.rejects(call("net", newcomer, {}, "three"));
  await call("see", newcomer, {}, "three");
  assert.doesNotMatch(await call("net", newcomer, {}, "three"), /422/);
  assert.deepEqual(posts, [["signed_in=1", "unsaved:Paris"]]);
  assert.equal(await chrome.evaluate(second, "notes.value + city.value"), "other work");

  await chrome.evaluate(first, "city.replaceWith(city.cloneNode())");
  await assert.rejects(call("fill", tab, { ref: ref(freshDraft, "City"), value: "wrong" }));
  await chrome.evaluate(first, "history.pushState(null, '', '/new')");
  await assert.rejects(call("click", tab, { ref: ref(a, "Save") }));
  const next = await list("/new");
  const view = await call("see", next);
  await chrome.evaluate(first, "location.reload()");
  await until(async () => (await list("/new")) !== next, "document replacement");
  await assert.rejects(call("click", next, { ref: ref(view, "Save") }));
  await chrome.evaluate(second, "window.close()").catch(() => {});
  await until(async () => !(await chrome.pages()).some(p => p.targetId === second), "closed tab");
  await assert.rejects(call("click", other, { ref: ref(b, "Save") }, "two"));
  const opened = await call("open", undefined, { value: base + "/three" });
  assert.match(await call("see", opened.split(" ")[0]), /City/);
  assert.equal(posts.length, 1);
  assert.equal((await chrome.pages()).some(p => p.targetId === first), true);

  // CDP loads an extension for one browser process, unlike manual installation.
  // Reuse the same native registration but start a new process and new Pi session.
  await chrome.close();
  chrome = await launch(env, extension);
  await until(() => call("tabs", undefined, {}, "fresh").catch(() => false), "restart");
  await assert.rejects(call("see", opened.split(" ")[0]));
  const fresh = await call("open", undefined, { value: base + "/four" }, "fresh");
  assert.match(await call("see", fresh.split(" ")[0], {}, "fresh"), /City/);
});
