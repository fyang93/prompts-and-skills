// Live check: count socket-level HTTP requests rather than inferring reuse from elapsed time.
import { channel } from "node:diagnostics_channel";
import assert from "node:assert/strict";
import { pageCache, readPage } from "../../../../packages/pi-search/src/page.mjs";

const targets = [
  ["https://docs.python.org/3/library/pathlib.html", ["Path.walk", "Path.glob", "Path.rglob"]],
  [
    "https://developer.mozilla.org/zh-CN/docs/Web/API/AbortSignal/timeout_static",
    ["TimeoutError", "活动", "AbortError"],
  ],
];

let requests = 0;
const events = channel("http.client.request.start");
const count = () => requests++;
events.subscribe(count);
try {
  for (const [url, terms] of targets) {
    const run = async (cache) => {
      requests = 0;
      const results = [];
      for (const match of terms) {
        const value = await readPage({ url, match }, { read: ["http"], maxChars: 6000 }, undefined, cache);
        assert.ok(value.includes(match), match);
        results.push(value);
      }
      return { requests, results };
    };
    const direct = await run();
    const cached = await run(pageCache());
    assert.deepEqual(cached.results, direct.results);
    console.log(url, direct.requests, "→", cached.requests);
    assert.equal(cached.requests, 1, "Check for a redirect or a changed Cache-Control policy");
  }
} finally {
  events.unsubscribe(count);
}
