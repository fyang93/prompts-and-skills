import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { load, save } from "../../../../packages/pi-search/src/settings.mjs";
import { pageCache, readPage } from "../../../../packages/pi-search/src/page.mjs";
import { search } from "../../../../packages/pi-search/src/search.mjs";

const url = "https://docs.example.org/data";
const config = { read: ["http"] };
const body = (s) => s.slice(s.indexOf("\n") + 1).split("\n… offset=")[0];
const next = (s) => Number(s.match(/… offset=(\d+)/)?.[1]);

test("no implicit document cap after loading and saving defaults; search keeps its own budget", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "read-limit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "settings.json");
  save(path, load(path));
  const defaults = load(path);
  assert.equal(defaults.maxChars, undefined);
  const page = '{"name":"one   two","value":"' + "a".repeat(38000) + '"}';
  const read = (params) => readPage({ url, ...params }, load(path), null, async () => page);
  assert.equal(body(await read({})), page);
  assert.equal(next(await read({ limit: 12000 })), 12000);
  const snippet = await search({ query: "data" }, defaults, null, null,
    async () => [{ url, title: "Example", snippet: "Found" }]);
  assert.match(snippet, /Found/);
  save(path, { maxChars: 8000 });
  assert.equal(next(await read({ limit: 12000 })), 8000);
  assert.equal(next(await read({ limit: 200 })), 200);
  for (const maxChars of [null, false, -2, "500"]) {
    save(path, { maxChars });
    assert.throws(() => load(path), /maxChars/);
  }
});

test("changing limit never changes the selected result order or causes another download", async () => {
  let calls = 0;
  const cache = pageCache(async () => {
    calls++;
    return ("first evidence " + "x".repeat(700)).repeat(20) + "last evidence";
  });
  const read = (params) => readPage({ url, match: ["first", "last"], ...params }, config, null, cache);
  const all = body(await read({}));
  const first = await read({ limit: 80 });
  const second = await read({ limit: 1200, offset: next(first) });
  const end = await read({ offset: next(second) });
  assert.equal(body(first) + body(second) + body(end), all);
  assert.match(body(second), /last evidence/);
  assert.equal(calls, 1);
});

test("anchors and explicit literals choose evidence independently of slicing", async () => {
  const html = "<main><h2 id='here'>Here</h2><p>" + "x".repeat(8000) +
    "target fact</p><h2>Other</h2>hidden sibling</main>";
  const cache = pageCache(async () => ({ html }));
  const read = (params) => readPage({ url: url + "#here", ...params }, config, null, cache);
  const full = body(await read({}));
  assert.ok(full.length > 8000 && !full.includes("sibling"));
  const match = body(await read({ match: "target" }));
  assert.ok(match.length < 600 && match.includes("target fact"));
  assert.equal(body(await read({ limit: 90 })), full.slice(0, 90));
});

test("Pi byte and line ceilings return reusable offsets, preserve Unicode and offer local extraction", async () => {
  const data = "🚀中文\nnext\nlast\nend";
  const cache = pageCache(async () => data);
  const files = { save: async (s) => { assert.equal(s, data); return "/tmp/extracted"; } };
  const read = (params, output) => readPage({ url, ...params }, config, null, cache, files, output);
  const first = await read({ limit: 12000 }, { maxBytes: 8, maxLines: 3 });
  assert.equal(body(first), "🚀中");
  assert.match(first, /Extracted text: \/tmp\/extracted/);
  const second = await read({ offset: next(first) }, { maxBytes: 80, maxLines: 2 });
  assert.equal(body(second), "文\nnext\n");
  const third = await read({ offset: next(second) }, { maxBytes: 80, maxLines: 2 });
  assert.equal(body(first) + body(second) + body(third), data);
  assert.equal(body(await read({ limit: 1 }, { maxBytes: 80 })), "🚀");
});

test("an exceptionally small host window cannot loop on a longer number", async () => {
  const data = "1234567890";
  const cache = pageCache(async () => data);
  let offset = 0, result = "";
  while (offset < data.length) {
    const page = await readPage({ url, offset }, config, null, cache, null, { maxBytes: 4 });
    result += body(page);
    const position = next(page) || data.length;
    assert.ok(position > offset);
    offset = position;
  }
  assert.equal(result, data);
});

test("PDF pagination follows the requested size and keeps the physical page", async () => {
  const cache = pageCache(async () => ({ pdf: "opening\f" + "y".repeat(7700) + "end" }));
  const a = await readPage({ url, limit: 4000 }, config, null, cache);
  assert.equal(next(a), 4000);
  const b = await readPage({ url, offset: next(a) }, config, null, cache);
  assert.match(body(b), /^\[PDF p\. 2\]\ny+end$/);
  assert.ok(body(await readPage({ url }, config, null, cache)).endsWith("end"));
});

test("invalid call limits fail before fetching", async () => {
  for (const limit of [null, 0, -1, 3.5, "30", Infinity, Number.MAX_SAFE_INTEGER + 1])
    await assert.rejects(readPage({ url, limit }, config, null, assert.fail), /limit/);
});
