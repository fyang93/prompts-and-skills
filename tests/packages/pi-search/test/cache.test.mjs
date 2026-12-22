import test from "node:test";
import assert from "node:assert/strict";
import { sessionCache } from "../../../../packages/pi-search/src/cache.mjs";
import { pageCache, readPage } from "../../../../packages/pi-search/src/page.mjs";
import { request, search, searchCache } from "../../../../packages/pi-search/src/search.mjs";

const url = "https://example.org/docs";
const config = { search: ["keenable"], read: ["http"], width: 1, maxChars: 800 };
const rows = [{ url, title: "Manual", snippet: "Sample".repeat(80) }];

test("same anonymous query shares a flight and short TTL, not scope, count or output budget", async () => {
  let now = 0,
    calls = 0;
  const ctx = { queries: searchCache(() => now) };
  const run = async () => {
    calls++;
    return rows;
  };
  const ask = (q = "query", n = 3, options = {}, session = ctx) =>
    search({ query: q, limit: n }, { ...config, ...options }, session, null, run);
  const [first, second] = await Promise.all([ask(), ask(" query ")]);
  assert.equal(first, second);
  assert.equal(calls, 1);
  assert.ok((await ask("query", 3, { maxChars: 80 })).length <= 80);
  assert.equal(calls, 1);
  await assert.rejects(ask("query", 3, { search: [] }), /enable search/);
  await ask("query", 3, { search: ["exa-mcp"] });
  await ask("query", 4);
  await ask("Query");
  await ask("query", 3, {}, { queries: searchCache() });
  assert.equal(calls, 5);
  now = 30000;
  await ask();
  assert.equal(calls, 6);
  for (const id of ["openai", "keenable-api", "codex"]) {
    await Promise.all([ask("query", 3, { search: [id] }), ask("query", 3, { search: [id] })]);
  }
  assert.equal(calls, 12);
});

test("failures and empty results retry; cached fallback never skips a recovered first source", async () => {
  const log = [],
    ctx = { queries: searchCache() };
  const run = async (id) => {
    log.push(id);
    if (log.length === 1) throw Error("HTTP 503");
    if (log.length === 3) return [{ url: "invalid" }];
    return rows;
  };
  const ask = () =>
    search({ query: "alpha" }, { ...config, search: ["keenable", "parallel-mcp"] }, ctx, null, run);
  assert.match(await ask(), /parallel-mcp/);
  assert.match(await ask(), /parallel-mcp/);
  assert.match(await ask(), /keenable/);
  assert.deepEqual(log, ["keenable", "parallel-mcp", "keenable", "keenable"]);
});

test("429 skips only the limited source until Retry-After, respecting current scope and warm hits", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = async () => new Response("", { status: 429, headers: { "Retry-After": "2" } });
  let now = 0;
  const ctx = { queries: searchCache(() => now) },
    calls = [];
  const run = async (id, q) => {
    calls.push(id);
    if (q === "busy" && id === "keenable") return request(url);
    return rows;
  };
  const ask = (query, sources = config.search) =>
    search({ query }, { ...config, search: sources }, ctx, null, run);
  await ask("warm");
  assert.match(await ask("busy", ["keenable", "exa-mcp"]), /exa-mcp/);
  assert.match(await ask("warm"), /Manual/);
  assert.match(await ask("cold"), /HTTP 429/);
  now = 1999;
  assert.match(await ask("other", ["keenable", "parallel-mcp"]), /parallel-mcp/);
  now++;
  assert.match(await ask("cold"), /Manual/);
  assert.deepEqual(calls, ["keenable", "keenable", "exa-mcp", "parallel-mcp", "keenable"]);
});

test("concurrent anchors share the HTTP response, never the selection", async () => {
  let calls = 0;
  const cache = pageCache(async () => {
    calls++;
    return { html: '<main><section id="a">First</section><section id="b">Second</section></main>' };
  });
  const [a, b] = await Promise.all(
    ["a", "b"].map((hash) => readPage({ url: url + "#" + hash }, config, null, cache)),
  );
  assert.equal(calls, 1);
  assert.match(a, /First/);
  assert.doesNotMatch(a, /Second/);
  assert.match(b, /Second/);
  assert.doesNotMatch(b, /First/);
});

test("one waiter can cancel; the last stops the fetch and a late response cannot overwrite a retry", async () => {
  const cache = sessionCache(2);
  let transport;
  const gate = Promise.withResolvers();
  const load = async (s) => {
    transport = s;
    return gate.promise;
  };
  const a = new AbortController(),
    b = new AbortController();
  const one = cache("a", a.signal, load),
    two = cache("a", b.signal, load);
  await Promise.resolve();
  a.abort();
  await assert.rejects(one, { name: "AbortError" });
  assert.equal(transport.aborted, false);
  b.abort();
  await assert.rejects(two, { name: "AbortError" });
  assert.equal(transport.aborted, true);
  const fresh = async () => ({ value: "new", ttl: 10000 });
  assert.equal(await cache("a", null, fresh), "new");
  gate.resolve({ value: "old", ttl: 10000 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await cache("a", null, load), "new");
  await assert.rejects(cache("a", a.signal, load), { name: "AbortError" });
});
