// Replay one set of public search hits through both renderers; no user configuration.
import { search, request } from "../../../packages/pi-search/src/search.mjs";
const pairs = [];
for (const query of [
  "mozilla readability parse article github",
  "Node.js AbortSignal.any docs",
  "Python asyncio TaskGroup example",
  "React useEffect 清理函数 官方文档",
  "git worktree prune manual",
]) {
  const { results } = await request(
    "https://api.keenable.ai/v1/search/public",
    AbortSignal.timeout(10000),
    { query, max_results: 5 },
    { "X-Keenable-Title": "pi-search" },
  );
  // setwhite/pi-extensions packages/pi-web-search-lite 0.16.0 src/tools/search.ts
  const lite =
    "web_search: " +
    results.length +
    " results (provider: keenable, max_results: 5)\n\n" +
    results
      .map(({ title, url, snippet, description }, i) => {
        const excerpt = (snippet ?? description ?? "")
          .replace(/\s+/g, " ")
          .trim();
        return [
          i + 1 + ". " + (title || url),
          "   " + url,
          ...(excerpt ? ["   " + excerpt] : []),
        ].join("\n");
      })
      .join("\n\n");
  const ours = await search(
    { query, limit: 5 },
    { search: ["keenable"], width: 1, maxChars: 6000 },
    null,
    null,
    async () => results,
  );
  if (!results.length || !results.every((r) => ours.includes(r.url)))
    throw Error("Missing source URL");
  pairs.push([lite, ours]);
}
console.log(JSON.stringify(pairs));
