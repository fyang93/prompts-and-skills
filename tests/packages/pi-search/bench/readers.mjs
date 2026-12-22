// Anonymous readers only. Each gets the same public URL and a 6000-character budget.
import { readPage } from "../../../../packages/pi-search/src/page.mjs";
for (const [url, expected] of [
  ["https://example.com/", /documentation examples/i],
  ["https://quotes.toscrape.com/js/", /the world as we have created it/i],
  ["https://quotes.toscrape.com/js-delayed/", /the world as we have created it/i],
  ["https://www.scrapethissite.com/pages/ajax-javascript/", /oscar winning films/i],
  ["https://docs.python.org/3/library/functions.html#zip", /strict=True/i],
  ["https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/timeout_static", /TimeoutError/],
]) {
  console.log(url);
  await Promise.all(
    ["http", "exa-mcp", "keenable", "jina"].map(async (id) => {
      const start = Date.now();
      try {
        const result = await readPage({ url }, { read: [id], maxChars: 6000 });
        const text = result.slice(result.indexOf("\n") + 1);
        console.log(id, Date.now() - start, text.length, expected.test(text) ? "hit" : "miss");
      } catch {
        console.log(id, Date.now() - start, "failed");
      }
    }),
  );
}
