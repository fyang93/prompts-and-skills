import test from "node:test";
import assert from "node:assert/strict";
import { extract, pageCache, readPage } from "../../../../packages/pi-search/src/page.mjs";
import { search } from "../../../../packages/pi-search/src/search.mjs";

const url = "https://example.org/reference";
const config = { read: ["http"], maxChars: 600, search: ["keenable"], width: 1 };

test("keep the real article, not hidden widgets, navigation or shadow CSS", async () => {
  const html =
    "<html><body><nav>menu</nav><main><h1>timeout</h1>" +
    '<template shadowrootmode="open"><style>noise</style>shell</template>' +
    "<div hidden>discard</div><p>活动时间</p><code>TimeoutError</code></main><aside>ads</aside></body></html>";
  const text = await extract(html);
  assert.match(text, /活动时间/);
  assert.match(text, /TimeoutError/);
  assert.doesNotMatch(text, /noise|shell|menu|discard|ads/);
});

test("compact HTML keeps table rows and columns distinct without splitting inline symbols", async () => {
  const html = '<main><section id="history"><h2>API.<code>run</code></h2><table>' +
    '<tr><th>Version</th><th>Change</th></tr><tr><td>v3.0</td><td>Stable</td></tr>' +
    '<tr><td>v2.1</td><td>Preview</td></tr></table></section></main>';
  for (const hash of ["", "#history"]) {
    const text = await extract(html, hash);
    assert.match(text, /API\.run\s+Version\s+Change\s+v3\.0\s+Stable\s+v2\.1\s+Preview/);
  }
});

test("a deep link selects a complete definition, including late details", async () => {
  const html =
    '<html><body><main><p>other</p><dl><dt id="lib.walk">walk()</dt><dd>' +
    "example ".repeat(180) +
    "Added: 4.2</dd></dl></main></body></html>";
  const entry = await extract(html, "#lib%2Ewalk");
  assert.doesNotMatch(entry, /other/);
  assert.match(entry, /walk\(\)[\s\S]*Added: 4.2/);
  assert.match(await extract(html, "#unknown"), /other/);
});

test("reuse text across pagination and new terms, not across sessions or disabled scopes", async () => {
  let count = 0;
  const get = async () => {
    count++;
    return "front " + "ab".repeat(2000) + " ENDWORD";
  };
  const cache = pageCache(get);
  const read = (extra) => readPage({ url, ...extra }, config, undefined, cache);
  assert.match(await read({}), /offset=600/);
  assert.match(await read({ offset: 600 }), /offset=1200/);
  assert.match(await read({ match: "endword" }), /ENDWORD/);
  assert.match(await read({ match: "missing" }), /No match/);
  assert.equal(count, 1);
  await assert.rejects(readPage({ url }, { ...config, read: [] }, undefined, cache), /No applicable/);
  await readPage({ url }, config, undefined, pageCache(get));
  assert.equal(count, 2);
});

test("cache has bounded TTL, item size and capacity; failed and forbidden reads retry", async () => {
  let calls = 0,
    time = 0;
  const fetch = pageCache(
    async (u, signal, depth, policy) => {
      calls++;
      if (u.hash === "#fail") throw Error("network");
      if (u.hash === "#private") policy.ttl = 0;
      if (u.hash === "#big") return "x".repeat(500001);
      return String(calls);
    },
    () => time,
  );
  const read = (suffix = "") => fetch(new URL(url + suffix));
  assert.equal(await read(), await read());
  time = 60000;
  assert.equal(await read(), "2");
  for (let i = 0; i < 8; i++) await read("#" + i);
  assert.equal(await read(), "11");
  for (const variant of ["#fail", "#private", "#big"]) {
    const before = calls;
    for (let j = 0; j < 2; j++) await read(variant).catch(() => {});
    assert.equal(calls, before + 2);
  }
});

test("default result count is small; explicit broad searches keep all requested source links", async () => {
  const run = async (_, q, n) =>
    Array.from({ length: n }, (_, i) => ({ url: url + i, title: q, snippet: "text ".repeat(200) }));
  const query = "query";
  const baseline = { ...config, maxChars: 6000 };
  const small = await search({ query }, baseline, null, null, run);
  const large = await search({ query, limit: 8 }, baseline, null, null, run);
  assert.equal(small.split("https://").length - 1, 3);
  assert.equal(large.split("https://").length - 1, 8);
  assert.ok(small.length < 1000);
});
