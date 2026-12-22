// Replay identical HTML, not provider output. Pass trusted Lite and previous package paths.
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { extract } from "../../../../packages/pi-search/src/page.mjs";
const { htmlToText } = await import(resolve(process.argv[2], "src/extractors/html.ts"));
const { extract: before } = await import(resolve(process.argv[3], "src/page.mjs"));
const cases = [
  ["https://pkg.go.dev/strings#CutPrefix", /empty string/, /s, false/],
  ["https://git-scm.com/docs/git-restore#_description", /restore source/, /HEAD/, /index/],
  ["https://www.sqlite.org/lang_select.html#limitoffset", /negative/, /comma/],
  ["https://doc.rust-lang.org/std/primitive.str.html#method.split_once", /first occurrence/, /None/],
  ["https://pkg.go.dev/time#ParseDuration", /signed sequence/, /ms/],
  ["https://doc.rust-lang.org/std/primitive.str.html#method.rsplit_once", /last occurrence/, /None/],
  ["https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.5", /404/, /heuristically cacheable/],
  ["https://nodejs.org/api/fs.html#fspromisesreadfilepath-options", /v10\.0\.0/, /AbortSignal/],
  ["https://docs.python.org/3/library/json.html#json.dumps", /formatted/, /string|str/],
  ["https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/429", /Retry-After/, /Too Many Requests/],
];
const stats = [];
for (const [url, ...checks] of cases) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw Error("HTTP " + response.status + " " + url);
  const html = await response.text();
  for (const [arm, fn] of Object.entries({ lite: htmlToText, previous: before, ours: extract })) {
    const start = performance.now();
    const full = (await fn(html, new URL(url).hash))
      .trim()
      .replace(/[ \t]+/g, " ")
      .replace(/ *\r?\n[ \r\n]*/g, "\n");
    const visible = full.slice(0, 6000);
    const statsRow = {
      url,
      arm,
      ms: Math.round(performance.now() - start),
      chars: visible.length,
      hit: checks.every((re) => re.test(visible)),
      fullHit: checks.every((re) => re.test(full)),
    };
    stats.push(statsRow);
    console.log(JSON.stringify(statsRow));
  }
}
