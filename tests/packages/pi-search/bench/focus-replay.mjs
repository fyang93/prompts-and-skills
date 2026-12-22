// Offline diagnostic: node bench/focus-replay.mjs rfc3339.txt rfc9110.txt
import { readFileSync } from "node:fs";
import { readPage } from "../../../../packages/pi-search/src/page.mjs";

const cases = [
  ["3339", ["22:50:00Z", "1937-01-01T12:00:27.87+00:20", "1998-12-31"], [
    ["4.2", "5.8", "Appendix D"],
    ["4.2.", "5.8.", "Netherlands", "Appendix D", "UTC"],
    ["4.2", "Netherlands", "Leap Seconds", "Appendix D", "UTC time"],
    ["4.2", "5.8", "Netherlands", "leap second", "Appendix D", "UTC"],
  ]],
  ["9110", ["8000 octets", "308 response is heuristically", "Allow header field in a 405"], [
    ["4.1.", "15.4.9.", "15.5.6."],
    ["4.1. URI References", "308 Permanent Redirect", "405 Method Not Allowed"],
    ["URI References", "15.4.9", "15.5.6", "octets", "heuristically cacheable", "Allow"],
  ]],
];
for (const [i, [id, targets, queries]] of cases.entries()) {
  const body = readFileSync(process.argv[2 + i], "utf8");
  for (const match of queries) {
    const text = await readPage({ url: "https://example.org/" + id, match },
      { read: ["http"], maxChars: 6000 }, null, async () => body);
    const missing = targets.filter(t => !text.includes(t));
    console.log(JSON.stringify({ id, match, missing }));
  }
}
