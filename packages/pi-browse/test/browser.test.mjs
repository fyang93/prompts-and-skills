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
  return { api, call, calls, key, events, frame };
}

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
  resolve();
  await first;
  await assert.rejects(call("click", b, "b"), /see again/);
  await call("see", b, "b");
  assert.equal(await call("click", b, "b"), "ok");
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

test("network evidence is bounded and belongs to the observed document only", async () => {
  const { call, key, events } = fixture();
  const tab = await key();
  const e = { tabId: 41, documentId: "doc1", method: "POST", url: "https://example.org/save?q=private" };
  events.done({ ...e, requestId: 1, statusCode: 200 });
  await call("see", tab);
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
  assert.equal((await call("net", tab)).split("\n").length, 12);
});
