// Compare whole attempts, never discard a failed attempt's usage.
import { readFileSync } from "node:fs";
const rows = readFileSync(process.argv[2] ?? new URL("./acceptance.jsonl", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map(JSON.parse);
if (new Set(rows.map((r) => r.profile)).size !== 1) throw Error("Summarize one profile at a time");
const duel = rows.some((r) => r.arm === "previous") && !rows.some((r) => r.arm === "access");
const ok = (r) => r.review?.pass ?? r.pass;
const runKey = (r) => r.id + "-" + r.round;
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
const complete = [...Map.groupBy(rows, runKey).values()].filter(
  (g) => new Set(g.map((r) => r.arm)).size === 3 && g.length === 3 && g.every(ok),
);
report("Same three successes only", complete.flat());
report(
  "Exclude every pair where an arm timed out",
  [...Map.groupBy(rows, runKey).values()]
    .filter((g) => g.length === 3 && !g.some((r) => r.stop === "timeout"))
    .flat(),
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
for (const id of ["lite", duel ? "previous" : "access"]) {
  let paired = complete.map((g) => [g.find((r) => r.arm === "ours"), g.find((r) => r.arm === id)]);
  console.log("ours vs " + id + " (wins / ties / losses, three successes only)");
  for (const k of ["tokens", "turns", "requests", "ms"]) {
    const diff = paired.map(([a, b]) => metric(a)[k] - metric(b)[k]);
    console.log(k, [-1, 0, 1].map((sign) => diff.filter((x) => Math.sign(x) === sign).length).join("/"));
  }
}
