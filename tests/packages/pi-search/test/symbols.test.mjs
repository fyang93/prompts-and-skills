import { test } from "node:test";
import assert from "node:assert/strict";
import { pageCache, readPage } from "../../../../packages/pi-search/src/page.mjs";
import { search } from "../../../../packages/pi-search/src/search.mjs";

const url = "https://docs.example.org/reference";

test("empty call notation finds a documented signature only if the literal is absent", async () => {
  const read = (body) =>
    readPage(
      { url, match: "File.open()" },
      config,
      undefined,
      pageCache(async () => body),
    );
  const signature = "File.open(path, flags) — available since 2.1";
  assert.match(await read(signature), /since 2\.1/);
  assert.match(await read("File.opened(path)"), /No match/);
  const literal = await read(signature + " ".repeat(2) + "x".repeat(800) + "File.open() — no arguments");
  assert.match(literal, /no arguments/);
  assert.doesNotMatch(literal, /since 2\.1/);
});
const config = { read: ["http"], maxChars: 5000 };
const page = {
  html: `<html><body><main>
<p>Introduction</p>
<dl><dt id="api.One.open">One.open(file)</dt><dd>${"example ".repeat(160)}Since version 4</dd></dl>
<dl><dt id="api.Two.open">Two.open(socket)</dt><dd>Since version 5</dd></dl>
</main></body></html>`,
};

test("one public response serves multiple deep links and symbol matches without leaking a previous focus", async () => {
  let requests = 0;
  const cache = pageCache(async () => {
    requests++;
    return page;
  });
  const read = (hash, match) => readPage({ url: url + hash, match }, config, undefined, cache);
  const first = await read("", "One.open()");
  assert.match(first, /One.open\(file\)[\s\S]+Since version 4/);
  assert.doesNotMatch(first, /Introduction|Two.open/);
  const second = await read("#api.Two.open");
  assert.match(second, /Two.open\(socket\)/);
  assert.doesNotMatch(second, /One.open/);
  const both = await read("", "open");
  assert.match(both, /One.open[\s\S]+Two.open/);
  assert.match(await read(""), /Introduction/);
  assert.equal(requests, 1);
});

test("batched searches keep more candidates; long inline markdown links cannot displace nearby facts", async () => {
  const sizes = [];
  const output = await search(
    { query: ["a", "b"] },
    { ...config, search: ["keenable"], width: 1 },
    null,
    null,
    async (id, q, n) => {
      sizes.push(n);
      return [
        {
          url: url + q,
          title: q,
          snippet: "[link](https://example.com/" + "x".repeat(345) + ") stable since 4.0",
        },
      ];
    },
  );
  assert.deepEqual(sizes, [5, 5]);
  assert.ok(output.includes("link stable since 4.0"));
  assert.ok(output.includes(url + "b"));
});
