// Compare whole attempts, never discard a failed attempt's usage.
import { readFileSync } from "node:fs";
import { compareTasks, pairs, passed as ok } from "./paired.mjs";
const rows = readFileSync(process.argv[2] ?? new URL("./acceptance.jsonl", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map(JSON.parse);
const { arms, runs } = pairs(rows);
const duel = arms.includes("previous") && !arms.includes("access");
const middle = (a) => {
  a.sort((a, b) => a - b);
  return (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2;
};
const precision = (x) => Number(x.toFixed(2));
const byArm = (group) => Map.groupBy(group, (r) => r.arm);
const metric = (r) => ({
  tokens: r.tokens,
  turns: r.turns,
  requests: r.requests,
  ms: r.ms,
  toolMs: r.toolMs,
  calls: r.tools.length,
});
function report(label, group) {
  if (!group.length) return;
  console.log(label);
  console.table(
    [...byArm(group)].map(([arm, a]) => {
      const n = a.filter(ok).length;
      const sum = (k) => a.reduce((s, r) => s + metric(r)[k], 0);
      return {
        arm,
        ok: n + "/" + a.length,
        tokens: sum("tokens"),
        turns: sum("turns"),
        calls: sum("calls"),
        requests: sum("requests"),
        perOK: n ? Math.round(sum("tokens") / n) : null,
        roundsPerOK: n ? precision(sum("turns") / n) : null,
        requestsPerOK: n ? precision(sum("requests") / n) : null,
        secPerOK: n ? precision(sum("ms") / 1000 / n) : null,
        meanSec: precision(sum("ms") / 1000 / a.length),
        medianSec: precision(middle(a.map((r) => r.ms)) / 1000),
        ...(a.every(r => Number.isFinite(r.toolMs)) && {
          meanToolSec: precision(sum("toolMs") / 1000 / a.length),
          meanOtherSec: precision((sum("ms") - sum("toolMs")) / 1000 / a.length),
        }),
      };
    }),
  );
}
report("All attempts", rows);
const complete = runs.filter(g => g.every(ok));
report("All arms succeeded", complete.flat());
report(
  "Exclude every pair where an arm timed out",
  runs.filter(g => !g.some(r => r.stop === "timeout")).flat(),
);
const groups = rows[0].readLimits
  ? { text: ["timestamps", "uri"], json: ["vite"], pdf: ["bank"] }
  : rows[0].toolMs !== undefined
  ? {
      discovery: ["ev", "ecb", "languages", "bepi", "nobelmed", "contrast", "july"],
      documents: ["timestamps", "uri"],
      additions: ["contrast", "july", "uri"],
    }
  : duel
  ? {
      "Original comparison": ["ev", "ecb", "languages", "bepi", "temp", "robots", "express", "vite", "bank", "cash"],
      "Independent additions": ["mars", "timestamps", "nobelmed", "geojson"],
      "Repeated lookup cases": ["robots", "express", "vite"],
      discovery: ["ev", "ecb", "languages", "bepi", "nobelmed", "geojson"],
      documents: ["temp", "robots", "express", "vite", "mars", "timestamps"],
      pdf: ["bank", "cash"],
    }
  : rows[0].profile ? {
      discovery: ["ev", "ecb", "languages", "bepi"],
      documents: ["temp", "robots", "express", "vite"],
      pdf: ["bank", "cash"],
      followups: ["temp", "bank"],
      "Excluding PDFs": ["ev", "ecb", "languages", "bepi", "temp", "robots", "express", "vite"],
    }
  : {
      discovery: ["retire", "housing", "workers", "msft", "versions2", "climate"],
      html: ["vec", "sql", "csv"],
      pdf: ["brk", "catl", "fed"],
    };
for (const [key, ids] of Object.entries(groups))
  report(
    key,
    rows.filter((r) => ids.includes(r.id)),
  );
for (const id of arms.filter(arm => arm !== "ours")) {
  console.log("Paired by task; all attempts, descriptive ranges only (null = undefined)");
  console.log(JSON.stringify(compareTasks(runs, id), (_, x) => typeof x === "number" ? precision(x) : x));
  let paired = complete.map((g) => [g.find((r) => r.arm === "ours"), g.find((r) => r.arm === id)]);
  console.log("ours vs " + id + " (wins / ties / losses, all arms succeeded)");
  for (const k of ["tokens", "turns", "requests", "ms"]) {
    const diff = paired.map(([a, b]) => metric(a)[k] - metric(b)[k]);
    console.log(k, [-1, 0, 1].map((sign) => diff.filter((x) => Math.sign(x) === sign).length).join("/"));
  }
}
