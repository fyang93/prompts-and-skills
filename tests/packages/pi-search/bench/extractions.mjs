// Public documents, no credentials, no production settings. Run from the package root.
import { readFileSync, existsSync } from "node:fs";
import { extractionFiles } from "../../../../packages/pi-search/src/extractions.mjs";
import { pageCache, readPage } from "../../../../packages/pi-search/src/page.mjs";

const config = { read: ["http", "exa-mcp", "jina"], maxChars: 6000 };
const files = extractionFiles();
const cache = pageCache();
const paths = [];
try {
  for (const [url, match, target, second] of [
    [
      "https://static.cninfo.com.cn/finalpage/2024-10-30/1221556764.PDF",
      "发行同业存单收到的现金",
      "142,353",
      "113,184",
    ],
    [
      "https://static.cninfo.com.cn/finalpage/2025-04-03/1222993920.PDF",
      "贵州茅台酒巴黎贸易有限公司",
      "80,728,429.80",
      "170,899,152,276.34",
    ],
  ]) {
    // Diagnostic: compare the same question with a different enabled reader.
    for (const reader of ["exa-mcp", "jina"]) {
      try {
        const view = await readPage({ url, match, reader }, config, null, cache, files);
        const path = view.match(/\nExtracted text: (.+)$/)?.[1];
        if (path) paths.push(path);
        const saved = path ? readFileSync(path, "utf8") : "";
        console.log(
          JSON.stringify({
            url,
            reader: view.split("]")[0].slice(1),
            requested: reader,
            inlineHit: view.includes(target),
            noMatch: view.includes("No match in extracted text."),
            warned: view.includes("may be incomplete"),
            chars: saved.length,
            fileHit: saved.includes(target),
            otherFactInFile: saved.includes(second),
          }),
        );
      } catch (error) {
        console.log(JSON.stringify({ url, requested: reader, error: error.message }));
      }
    }
  }
} finally {
  await files.close();
  if (paths.some((path) => existsSync(path))) throw Error("Temporary file not removed");
}
