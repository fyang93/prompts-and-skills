// Usage: node bench/summary.mjs bench/results.jsonl
import { readFileSync } from "node:fs";

const rows = readFileSync(process.argv[2], "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
const groups = Map.groupBy(rows, (r) => r.arm);
const summary = {};
for (const [arm, runs] of groups) {
  const wins = runs.filter((r) => r.review?.pass ?? r.pass).length;
  const sum = (f) => runs.reduce((n, r) => n + f(r), 0);
  const tokens = sum((r) => r.tokens);
  const tasks = Map.groupBy(runs, (r) => r.id);
  summary[arm] = {
    success: wins + "/" + runs.length,
    tokens,
    perSuccess: wins ? Math.round(tokens / wins) : "—",
    turns: sum((r) => r.turns),
    calls: sum((r) => r.tools.length),
    requests: runs.every((r) => Number.isInteger(r.requests)) ? sum((r) => r.requests) : "—",
    ...Object.fromEntries(
      Array.from(tasks, ([task, group]) => [
        task,
        Math.round(group.reduce((n, r) => n + r.tokens, 0) / group.length),
      ]),
    ),
  };
}
console.table(summary);
