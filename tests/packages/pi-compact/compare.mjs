// node compare.mjs [--shape] [--accept] <extracted-baselines> <session.jsonl> ...
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { shape } from "./shape.mjs";
import assert from "node:assert/strict";
import { checkContinuity, checkSources, continuity } from "./cohort.mjs";

const acceptance = process.argv.includes("--accept");
const masked = process.argv.includes("--shape");
const [dir, ...inputs] = process.argv.slice(2).filter(x => x !== "--accept" && x !== "--shape");
if (acceptance) await checkSources(inputs);
if (!inputs.length) throw Error("Specify the baseline directory and at least one session");
const runner = fileURLToPath(new URL("./replay.mjs", import.meta.url));
const names = ["blackhole", "demand", "compact"];
const totals = new Map(names.map(name => [name, []]));
for (const input of inputs) {
  let schedule;
  const data = masked ? shape(readFileSync(input, "utf8").trimEnd().split("\n").map(JSON.parse))
    .map(entry => JSON.stringify(entry)).join("\n") : undefined;
  for (const name of names) {
    const out = execFileSync(process.execPath, ["--import", import.meta.resolve("tsx"), runner, name, masked ? "-" : input, dir],
      { encoding: "utf8", input: data });
    const run = JSON.parse(out.trim().split("\n").at(-1));
    const cuts = run.rows.map(r => r.fresh);
    schedule ??= cuts;
    assert.deepEqual(cuts, schedule);
    totals.get(name).push(run);
  }
}
function median(data) {
  data.sort((a, b) => a - b);
  return (data[Math.floor((data.length - 1)/2)] + data[Math.floor(data.length/2)]) / 2;
}
for (const [name, runs] of totals) {
  const rows = runs.flatMap(run => run.rows);
  const sum = key => runs.reduce((n, run) => n + run[key], 0);
  console.log(JSON.stringify({name, masked, ...continuity(runs), rounds:rows.length, skipped:sum("skipped"), calls:sum("calls"),
    hookMs:median(rows.map(r=>r.ms)), after:median(rows.map(r=>r.after)),
    maxSummary:Math.max(...runs.map(r=>r.maxSummaryTokens)),
    answers:[sum("answersVisible"),sum("answersScored")],
    latestUser:[sum("latestUserVerbatim"),sum("latestUserScored")], recall:[sum("found"),sum("cold")],
    archiveBytes:sum("archiveBytes")}));
  if (name === "compact") {
    assert.equal(sum("skipped"), 0);
    assert.equal(sum("calls"), 0);
    assert.ok(rows.every(r => r.chars <= 11000 && r.after < r.before));
    assert.equal(sum("found"), sum("cold"));
    if (acceptance) {
      assert.ok(rows.length >= 30, "At least 30 cuts required");
      checkContinuity(runs);
    }
  }
}
