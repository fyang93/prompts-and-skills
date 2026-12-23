// Re-score decisions without trusting the logged pass flag. Compare histories,
// not questions from one checkpoint, as the independent units.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { grade } from "./grade.mjs";
import { cases as pilot } from "./novel.mjs";

const light = (await Promise.all([0, 1, 2, 3, 4].map((i) => import("./streams-" + i + ".mjs")))).flatMap(
  (m) => m.streams,
);
const dense = await Promise.all(
  [0, 1, 2, 3, 4].map(async (i) => (await import("./pressure-" + i + ".mjs")).stream),
);
for (const { phases, probes } of dense) {
  assert.equal(phases.length, 3);
  assert.equal(probes.length, 3);
  for (const { expect, question } of probes) {
    const locations = expect.slice(1).map((id) => {
      assert.ok(!question.includes(id));
      const hits = phases.flatMap((phase, i) =>
        phase.filter(([, body]) => body.includes(id)).map(([role]) => ({ role, i })),
      );
      assert.equal(hits.length, 1);
      assert.equal(hits[0].role, "tool");
      return hits[0].i;
    });
    assert.equal(new Set(locations).size, 2);
  }
}
const tasks = [...light, { probes: pilot }, ...dense];
const read = (path) =>
  readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
const rows = read(process.argv[2] ?? new URL("./selection-20261223.jsonl", import.meta.url));
const earlier = read(new URL("./memory-20261223.jsonl", import.meta.url));
const sum = (set, fn) => set.reduce((n, r) => n + Number(fn(r)), 0);
const used = new Set();
for (const [suite, ids] of [
  ["light", light.map((_, i) => i)],
  ["pilot", [10]],
  ["dense", dense.map((_, i) => i + 11)],
]) {
  const arms = ["source", "short", "pin", "write"];
  if (suite !== "light") arms.push("repair");
  for (const arm of arms) {
    const data = suite === "dense" || ["pin", "repair"].includes(arm) ? rows : earlier;
    const group = data.filter((r) => ids.includes(r.n) && r.arm === arm);
    const byStage = (stage) => group.filter((r) => r.stage === stage);
    const work = byStage("work"),
      cut = byStage("cut");
    for (const n of ids) {
      const probes = tasks[n].probes;
      const stages =
        arm === "repair"
          ? { work: 0, cut: 1, probe: probes.length, lookup: 0 }
          : {
              work: arm === "source" || (arm === "short" && suite !== "dense") ? 0 : 3,
              cut: arm === "source" ? 0 : 3,
              probe: probes.length,
              lookup: arm === "source" ? 0 : probes.length,
            };
      for (const [stage, count] of Object.entries(stages)) {
        const subset = byStage(stage).filter((r) => r.n === n);
        assert.deepEqual(
          subset.map((r) => r.i),
          Array.from({ length: count }, (_, i) => (arm === "repair" && stage === "cut" ? 2 : i)),
          arm + " " + n + " " + stage,
        );
        for (const row of subset) {
          if (data === rows) used.add(row);
          if (stage === "work") {
            assert.equal(typeof row.ok, "boolean");
            if (arm === "pin") assert.ok(row.priority.length <= 12 && !row.memory);
          } else if (stage === "cut") {
            assert.ok(row.chars > 0 && row.chars <= 11000);
            if (arm === "pin") {
              const selection = work.find((w) => w.n === n && w.i === row.i).priority;
              assert.ok(row.selected.every((id) => selection.includes(id)));
            }
          } else {
            const { expect, forbid } = probes[row.i];
            assert.equal(grade(row.answer, expect, forbid).passed, row.passed);
            const action = row.answer.split(/[\s`*|,:;，、：；。]+/u)[0];
            assert.equal(row.action, action === expect[0]);
            assert.equal(row.visible.length, 2);
            if (stage === "lookup") assert.ok(row.trace.length <= 4 && row.calls >= 1 && row.calls <= 3);
          }
        }
      }
    }
    const totals = (stage) => {
      const s = byStage(stage);
      if (!s.length) return null;
      return {
        correct: sum(s, (r) => r.passed),
        total: s.length,
        action: sum(s, (r) => r.action),
        complete: sum(ids, (n) => s.filter((r) => r.n === n).every((r) => r.passed)),
        visible: sum(s, (r) => r.visible.every(Boolean)),
        queries: sum(s, (r) => r.trace?.length ?? 0),
        input: sum(s, (r) => r.input),
        output: sum(s, (r) => r.output),
      };
    };
    console.log(
      JSON.stringify({
        suite,
        arm,
        work: work.length
          ? {
              ok: sum(work, (r) => r.ok),
              calls: work.length,
              input: sum(work, (r) => r.input),
              output: sum(work, (r) => r.output),
            }
          : null,
        changes: ["pin", "repair"].includes(arm) ? sum(cut, (r) => r.changed) : null,
        maxChars: Math.max(0, ...cut.map((r) => r.chars)),
        direct: totals("probe"),
        lookup: totals("lookup"),
      }),
    );
  }
}
assert.equal(used.size, rows.length);
