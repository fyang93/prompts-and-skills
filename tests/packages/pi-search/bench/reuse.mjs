// Live: two concurrent tools then a follow-up, on the same anonymous source/page.
import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { search, searchCache } from "../../../../packages/pi-search/src/search.mjs";
import { readPage, pageCache } from "../../../../packages/pi-search/src/page.mjs";

const config = { search: ["keenable"], read: ["http"], width: 1, maxChars: 6000 };
const url = "https://docs.python.org/3/library/pathlib.html";

async function measure(event, make, check) {
  let count = 0;
  const record = () => count++;
  const channelRef = channel(event);
  channelRef.subscribe(record);
  try {
    for (const reuse of [false, true]) {
      const run = make(reuse);
      count = 0;
      const values = await Promise.all([run(0), run(1)]);
      values.push(await run(2));
      check(values, reuse);
      console.log(event, reuse ? "shared" : "unshared", count);
      assert.equal(count, reuse ? 1 : 3);
    }
  } finally {
    channelRef.unsubscribe(record);
  }
}

await measure(
  "undici:request:create",
  (reuse) => {
    const ctx = reuse ? { queries: searchCache() } : {};
    return () => search({ query: "site:docs.python.org pathlib Path.glob" }, config, ctx);
  },
  (values, reuse) => {
    for (const result of values) assert.match(result, /https:\/\/docs\.python\.org\//);
    if (reuse) assert.equal(new Set(values).size, 1);
  },
);

const symbols = ["Path.walk", "Path.glob", "Path.rglob"];
let baseline;
await measure(
  "http.client.request.start",
  (reuse) => {
    const cache = reuse ? pageCache() : undefined;
    return (i) => readPage({ url: url + "#pathlib." + symbols[i], match: symbols[i] }, config, null, cache);
  },
  (values, reuse) => {
    values.forEach((v, i) => assert.ok(v.split("\n").slice(1).join("\n").includes(symbols[i])));
    if (!reuse) baseline = values;
    else assert.deepEqual(values, baseline);
  },
);
