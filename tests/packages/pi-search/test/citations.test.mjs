import test from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import { EventEmitter } from "node:events";
import { readPage } from "../../../../packages/pi-search/src/page.mjs";

const config = { read: ["http", "jina", "keenable"], maxChars: 500 };

test("unresolvable host is not retried by every reader or sent to a hosted service", async (t) => {
  const lookup = t.mock.method(dns, "lookup", async () => {
    throw Object.assign(Error("PRIVATE"), { code: "ENOTFOUND" });
  });
  syncBuiltinESMExports();
  t.after(() => {
    lookup.mock.restore();
    syncBuiltinESMExports();
  });
  const remote = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  await assert.rejects(
    readPage({ url: "https://example.invalid/notice" }, config),
    (e) => /did not resolve/.test(e.message) && !e.message.includes("PRIVATE"),
  );
  assert.equal(lookup.mock.callCount(), 1);
  assert.equal(remote.mock.callCount(), 0);
});

test("a hosted copy does not conceal a missing original; ordinary network failures can still fall back", async (t) => {
  let status = 404;
  t.mock.method(https, "get", (_url, _options, callback) => {
    callback({ statusCode: status, headers: {}, destroy() {} });
    return new EventEmitter();
  });
  t.mock.method(globalThis, "fetch", async () => new Response("Copy of the page"));
  const params = { url: "https://93.184.216.34/article" };
  for (status of [404, 410]) {
    const copy = await readPage(params, config);
    assert.ok(copy.includes("HTTP " + status) && copy.includes("stale") && copy.includes("Copy of the page"));
    await assert.rejects(readPage(params, { ...config, read: ["http"] }), new RegExp("HTTP " + status));
  }
  status = 503;
  const recovered = await readPage(params, config);
  assert.match(recovered, /Copy of the page/);
  assert.doesNotMatch(recovered, /stale/);
});
