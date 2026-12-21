import test from "node:test";
import assert from "node:assert/strict";
import { createBrowser } from "../chrome/browser.js";

function fixture() {
  const events = {};
  const on = name => ({ addListener(fn) { events[name] = fn; } });
  const tab = { id: 41, title: "Inbox", windowId: 2, url: "https://example.org/inbox" };
  const frame = { documentId: "doc1", documentLifecycle: "active", url: tab.url };
  const calls = [];
  const api = {
    tabs: {
      query: async () => [tab], get: async () => tab,
      onRemoved: on("closed"), onReplaced: on("replaced"),
    },
    webNavigation: {
      getFrame: async () => frame,
      onCommitted: on("commit"), onHistoryStateUpdated: on("route"), onReferenceFragmentUpdated: on("hash"),
    },
    webRequest: { onBeforeRequest: on("start"), onCompleted: on("done"), onErrorOccurred: on("failed") },
    scripting: {
      executeScript: async options => {
        calls.push(options);
        return [{ documentId: frame.documentId, result: { text: "ok" } }];
      },
    },
  };
  const run = createBrowser(api);
  const call = (op, tab, session = "a") => run({ session, op, tab, ref: "r1", value: "value" });
  const key = async session => (await call("tabs", undefined, session)).split(" ")[0];
  return { api, run, call, calls, key, events, frame };
}

test("open creates a background tab unless explicitly asked to activate it", async () => {
  const { api, run } = fixture();
  const tab = await api.tabs.get();
  tab.status = "complete";
  const created = [];
  api.tabs.create = async options => { created.push(options); return tab; };
  for (const options of [{}, { active: true }, { active: false }]) {
    await run({ session: "a", op: "open", value: tab.url, ...options });
  }
  assert.deepEqual(created, [false, true, false].map(active => ({ url: tab.url, active })));
});

test("only a live document handle from the calling session may dispatch", async () => {
  const { api, call, calls, key, frame } = fixture();
  const tab = await key();
  await assert.rejects(call("see"));
  await assert.rejects(call("click", tab));
  await assert.rejects(call("see", tab, "b"));
  await call("see", tab);
  assert.deepEqual(calls[0].target, { tabId: 41, documentIds: ["doc1"] });
  const live = await api.tabs.get();
  live.pendingUrl = "https://example.org/new";
  await assert.rejects(call("click", tab));
  delete live.pendingUrl;
  frame.documentId = "doc2"; // reload before Chrome notifies us
  await assert.rejects(call("click", tab));
  assert.notEqual(await key(), tab);
  assert.equal(calls.length, 1);
});

test("discard missing, mismatched, late and invalidated execution results; never replay", async () => {
  for (const failure of ["missing", "changed", "closed", "replaced", "route", "disconnect"]) {
    const { api, call, events, key } = fixture();
    const tab = await key();
    await call("see", tab);
    let attempts = 0;
    api.scripting.executeScript = async () => {
      attempts++;
      if (failure === "disconnect") throw Error("disconnected");
      if (failure === "missing") return [];
      if (failure === "closed") events.closed(41);
      if (failure === "replaced") events.replaced(42, 41);
      if (failure === "route") events.route({ frameId: 0, tabId: 41 });
      return [{ documentId: failure === "changed" ? "doc2" : "doc1", result: { text: "ok" } }];
    };
    await assert.rejects(call("click", tab), /Verify state/);
    assert.equal(attempts, 1);
  }
});

test("a concurrent write is rejected, and other sessions must read again", async () => {
  const { api, call, key } = fixture();
  const a = await key(), b = await key("b");
  await Promise.all([call("see", a), call("see", b, "b")]);
  const { promise, resolve } = Promise.withResolvers();
  const exec = api.scripting.executeScript;
  api.scripting.executeScript = async opts => { await promise; return exec(opts); };
  const first = call("fill", a);
  await assert.rejects(call("click", a), /busy/);
  await assert.rejects(call("see", a), /busy/);
  await assert.rejects(call("see", b, "b"), /busy/);
  resolve();
  await first;
  await assert.rejects(call("click", b, "b"), /see again/);
  await call("see", b, "b");
  assert.equal(await call("click", b, "b"), "ok");
});

test("a same-handle write fails immediately until all snapshots settle, even on error", async () => {
  const { api, call, calls, key } = fixture();
  const tab = await key();
  await call("see", tab);
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const exec = api.scripting.executeScript;
  api.scripting.executeScript = async opts => {
    api.scripting.executeScript = exec;
    started.resolve();
    await finish.promise;
    return exec(opts);
  };
  const snapshot = call("see", tab);
  await started.promise;
  assert.equal(await call("see", tab), "ok");
  await assert.rejects(call("fill", tab), /busy/);
  assert.equal(calls.length, 2);
  finish.reject(Error("disconnected"));
  await assert.rejects(snapshot, /Verify state/);
  assert.equal(await call("click", tab), "ok");
});

test("a late snapshot cannot re-enable another session after a write", async () => {
  const { api, call, key } = fixture();
  const a = await key(), b = await key("b");
  await call("see", a);
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const exec = api.scripting.executeScript;
  api.scripting.executeScript = async opts => {
    if (opts.args[0].op === "see") {
      started.resolve();
      await finish.promise;
    }
    return exec(opts);
  };
  const snapshot = call("see", b, "b");
  await started.promise;
  await call("fill", a);
  finish.resolve();
  await assert.rejects(snapshot, /changed while reading/);
  await assert.rejects(call("click", b, "b"), /see again/);
});

test("network windows are per session and use start order, not completion order", async () => {
  const { call, key, events } = fixture();
  const a = await key(), b = await key("b");
  const request = id => ({ tabId: 41, documentId: "doc1", method: "POST",
    url: "https://example.org/save", requestId: id });
  await call("see", a);
  events.start(request("old"));
  await assert.rejects(call("net", b, "b"), /see first/);
  await call("see", b, "b");
  events.done({ ...request("old"), statusCode: 200 });
  assert.doesNotMatch(await call("net", b, "b"), /200/);
  events.start(request("previous"));
  await call("click", a);
  events.done({ ...request("previous"), statusCode: 204 });
  events.start(request("fresh"));
  events.done({ ...request("fresh"), statusCode: 422 });
  const log = await call("net", a);
  assert.match(log, /^#previous POST 204/m);
  assert.match(log, /^\+ #fresh POST 422/m);
  await assert.rejects(call("net", b, "b"), /see first/);
  await call("see", b, "b");
  assert.doesNotMatch(await call("net", b, "b"), /200|204|422/);
});

test("a slow failure resurfaces in default net without changing its observation or action window", async () => {
  const { call, key, events, run } = fixture();
  const a = await key(), b = await key("b");
  const request = id => ({ tabId: 41, documentId: "doc1", method: "POST",
    url: "https://example.org/save", requestId: String(id) });
  await call("see", a);
  events.start(request(1));
  await call("click", a);
  for (let i = 2; i <= 41; i++) {
    events.start(request(i));
    events.done({ ...request(i), statusCode: 200 });
  }
  await call("see", b, "b");
  events.done({ ...request(1), statusCode: 500 });
  const log = await call("net", a);
  assert.match(log, /^#1 POST 500/m);
  assert.match(log, /^\+ #41 POST 200/m);
  assert.match(log, /truncated/i);
  assert.equal(await call("net", b, "b"), "No matching fetch/XHR observed.");
  const full = await run({ op: "net", session: "a", tab: a, limit: 40 });
  assert.equal(full.match(/#\d+ POST/g).length, 40);
  assert.match(await run({ op: "net", session: "a", tab: a, match: "missing" }), /truncated/i);
});

test("network evidence is bounded and belongs to the observed document only", async () => {
  const { call, key, events } = fixture();
  const tab = await key();
  const e = { tabId: 41, documentId: "doc1", method: "POST", url: "https://example.org/save?q=private" };
  events.start({ ...e, requestId: 1 });
  await call("see", tab);
  events.done({ ...e, requestId: 1, statusCode: 200 });
  events.failed({ ...e, requestId: 2, error: "blocked", documentId: "subframe" });
  events.done({ ...e, tabId: 42, requestId: 3, statusCode: 404 });
  events.start({ ...e, requestId: 4 });
  assert.match(await call("net", tab), /pending/);
  events.done({ ...e, requestId: 4, statusCode: 409 });
  assert.equal(await call("net", tab), "#4 POST 409 https://example.org/save");
  for (let i = 5; i <= 50; i++) {
    events.start({ ...e, requestId: i });
    events.failed({ ...e, requestId: i, error: "blocked" });
  }
  const log = await call("net", tab);
  assert.equal(log.match(/^#\d+ POST blocked/gm).length, 12);
  assert.match(log, /truncated/i);
  assert.match(log, /last 12 of 40/);
});
