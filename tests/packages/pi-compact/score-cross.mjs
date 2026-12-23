// Offline: rescore every answer, detect missing cells and report costs separately.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { grade } from "./grade.mjs";
import { cases } from "./holdout.mjs";
import { cases as novel } from "./novel.mjs";

const tasks = [...cases, ...novel];
const methods = ["full", "compact", "native", "demand", "blackhole", "observed", "freehand", "kernel"];
const cells = readFileSync(process.argv[2], "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
const sum = (values) => values.reduce((a, b) => a + b, 0);
const tokens = (u) => u.input + u.cached;
const positive = (scores) =>
  scores.filter((s) => {
    const task = tasks[s.index];
    const { passed } = grade(s.answer, task.expect, task.forbid);
    assert.equal(s.passed, passed);
    return passed;
  }).length;
function get(method, index, control = false, unprompted = false) {
  const rows = cells.filter(
    (r) =>
      r.method === method &&
      Boolean(r.unprompted) === unprompted &&
      Boolean(r.control) === control &&
      (index === "mixed" ? r.results : r.index === index),
  );
  assert.equal(rows.length, 1, method + " " + index + " control=" + control);
  const [row] = rows;
  assert.equal(row.model, "gpt-6.3-astra");
  assert.equal(row.cuts, Number(method !== "full"));
  assert.ok(method === "full" || row.chars < row.before);
  if (row.results) {
    const ids = (stage) => row.results.filter((s) => s.stage === stage).map((s) => s.index);
    assert.deepEqual(ids("decision"), unprompted ? [] : [6, 7, 8]);
    assert.deepEqual(
      ids("assisted"),
      !control && ["blackhole", "observed", "demand", "compact"].includes(method) ? [6, 7, 8] : [],
    );
  }
  return row;
}
assert.equal(cells.length, methods.length * (tasks.length + 1) + 4 + 2);
for (const method of methods) {
  const single = tasks.map((_, i) => get(method, i));
  const mixed = get(method, "mixed");
  const probes = mixed.results.filter((r) => r.stage === "decision");
  const aided = mixed.results.filter((r) => r.stage === "assisted");
  const silent = ["compact", "blackhole"].includes(method) ? get(method, "mixed", false, true).results : [];
  const total = (trials) => [...mixed.usage, ...trials.flatMap((s) => s.usage)];
  const handoff = single.flatMap((s) => s.usage.filter((u) => u.stage === "handoff"));
  console.log(
    JSON.stringify({
      method,
      single: positive(single),
      newOnly: positive(single.slice(6)),
      handoffCalls: handoff.length,
      handoffInput: sum(handoff.map(tokens)),
      handoffOutput: sum(handoff.map((u) => u.output)),
      singleInput: median(single.map((s) => tokens(s.usage.at(-1)))),
      mixed: positive(probes),
      mixedInput: median(probes.map((s) => tokens(s.usage[0]))),
      mixedEvidence: probes.filter((s) => s.visible.every(Boolean)).length,
      assisted: aided.length ? positive(aided) : null,
      lookups: sum(aided.map((s) => s.trace.length)),
      assistedCalls: sum(aided.map((s) => s.usage.length)),
      assistedInput: sum(aided.flatMap((s) => s.usage.map(tokens))),
      mixedHandoff: sum(mixed.usage.map(tokens)),
      directInput: sum(total(probes).map(tokens)),
      directOutput: sum(total(probes).map((u) => u.output)),
      withToolsInput: aided.length ? sum(total(aided).map(tokens)) : null,
      withToolsOutput: aided.length ? sum(total(aided).map((u) => u.output)) : null,
      unprompted: silent.length ? positive(silent) : null,
      unpromptedLookups: sum(silent.map((s) => s.trace.length)),
      unpromptedInput: silent.length ? sum(total(silent).map(tokens)) : null,
    }),
  );
}
console.log(
  JSON.stringify({
    swapSingle: positive([6, 7, 8].map((i) => get("compact", i, true))),
    swapMixed: positive(get("compact", "mixed", true).results),
  }),
);
