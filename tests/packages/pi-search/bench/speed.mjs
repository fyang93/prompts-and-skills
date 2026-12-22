// node bench/speed.mjs /path/to/lite /path/to/previous [local snapshot directory]
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import assert from "node:assert/strict";

const [lite, previous, snapshots] = process.argv.slice(2);
const { htmlToText } = await import(resolve(lite, "src/extractors/html.ts"));
const before = await import(resolve(previous, "src/page.mjs"));
const after = await import("../../../../packages/pi-search/src/page.mjs");
const cases = readFileSync(new URL("anchors.jsonl", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map(JSON.parse);
const urls = [
  ...new Set(cases.map((c) => c.url)),
  "https://example.com/",
  "https://quotes.toscrape.com/js/",
  "https://developer.mozilla.org/zh-CN/docs/Web/API/AbortSignal/timeout_static",
  "https://docs.python.org/3/library/functions.html",
];
const standardCount = urls.length;
const missing = [2, 6, 7, 9];
for (const i of missing) urls.push(urls[i].split("#")[0] + "#missing-anchor-probe");
const pages = [];
for (const [i, url] of urls.entries()) {
  if (i >= standardCount) pages.push(pages[missing[i - standardCount]]);
  else if (snapshots) pages.push(readFileSync(resolve(snapshots, String(i)), "utf8"));
  else {
    const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw Error(url + " HTTP " + r.status);
    pages.push(await r.text());
  }
}
const median = (times) => Number(times.sort((a, b) => a - b)[Math.floor(times.length / 2)].toFixed(3));
const normalize = (s) =>
  s
    .trim()
    .replace(/[ \t]+/g, " ")
    .replace(/ *\r?\n[ \r\n]*/g, "\n");
// Keep lazy-import startup separate. Package import itself is not timed.
for (const [label, fn] of [
  ["lite", htmlToText],
  ["previous", before.extract],
  ["ours", after.extract],
]) {
  const start = performance.now();
  await fn(pages[0], new URL(urls[0]).hash);
  console.error("First extraction (ms)", label, (performance.now() - start).toFixed(2));
}
for (const [i, url] of urls.entries()) {
  const html = pages[i],
    hash = new URL(url).hash;
  const ops = {
    lite: () => htmlToText(html),
    previous: () => before.extract(html, hash),
    ours: () => after.extract(html, hash),
  };
  for (const [name, impl] of [
    ["repeatBefore", before],
    ["repeatAfter", after],
  ]) {
    const cache = impl.pageCache(async () => ({ html }));
    ops[name] = () => impl.readPage({ url }, { read: ["http"], maxChars: 6000 }, null, cache);
  }
  const keys = Object.keys(ops),
    timings = Object.fromEntries(keys.map((k) => [k, []]));
  const runs = html.length <= 500000 ? keys : keys.slice(0, 3);
  for (let pass = 0; pass < 8; pass++) {
    const result = {};
    for (let j = 0; j < runs.length; j++) {
      const k = runs[(j + pass) % runs.length];
      const start = performance.now();
      const value = await ops[k]();
      result[k] = k === "previous" || k === "ours" ? normalize(value) : value;
      if (pass) timings[k].push(performance.now() - start);
    }
    assert.ok(result.ours === result.previous, "Normalized output changed: " + url);
    assert.ok(result.repeatBefore === result.repeatAfter, "Cached output changed: " + url);
  }
  console.log(
    JSON.stringify({ url, chars: html.length, ...Object.fromEntries(runs.map((k) => [k, median(timings[k])])) }),
  );
}
