// Offline. Re-grade raw responses; reject dropped cells, repeats, or changed labels.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { grade } from "./grade.mjs";
import { cases as previous } from "./novel.mjs";

const streams = (await Promise.all([0, 1, 2, 3, 4].map((n) => import("./streams-" + n + ".mjs")))).flatMap(
  (m) => m.streams,
);
assert.equal(streams.length, 10);
const input = process.argv[2] ?? new URL("./memory-20261223.jsonl", import.meta.url);
const rows = readFileSync(input, "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
const arms = ["source", "plain", "note", "fill", "short", "write"];
const sum = (set, f) => set.reduce((n, r) => n + f(r), 0);
const counts = (set) => ({
  ok: sum(set, (r) => +r.passed),
  total: set.length,
  allIDs: sum(set, (r) => Number(r.visible.every(Boolean))),
  wrongChoice: sum(set, (r) => +r.wrong),
  input: sum(set, (r) => r.input),
  output: sum(set, (r) => r.output),
  cache: sum(set, (r) => r.cache),
  calls: sum(set, (r) => r.calls ?? 1),
  queries: sum(set, (r) => r.trace?.length ?? 0),
});
const seen = new Set();
for (const pilot of [false, true]) {
  for (const arm of arms) {
    const group = rows.filter((r) => r.arm === arm && (r.n === 10) === pilot);
    const withLookup = ["plain", "fill", "short", "write"].includes(arm);
    const writer = ["plain", "note", "write"].includes(arm);
    for (const n of pilot ? [10] : streams.keys()) {
      const probes = n === 10 ? previous : streams[n].probes;
      const needs = {
        work: writer ? 3 : 0,
        cut: arm === "source" ? 0 : 3,
        probe: probes.length,
        lookup: withLookup ? probes.length : 0,
      };
      for (const [stage, count] of Object.entries(needs)) {
        const subset = group.filter((r) => r.n === n && r.stage === stage).sort((a, b) => a.i - b.i);
        assert.deepEqual(
          subset.map((r) => r.i),
          Array.from({ length: count }, (_, i) => i),
          [arm, n, stage].join("/"),
        );
        for (const r of subset) {
          seen.add(r);
          if (stage === "cut") assert.ok(r.chars > 0 && r.chars <= 11000);
          else if (stage === "work") assert.ok(typeof r.memory === "string" && r.memory.length <= 1800);
          else {
            const { expect, forbid } = probes[r.i];
            assert.equal(r.passed, grade(r.answer, expect, forbid).passed);
            assert.equal(r.wrong, forbid.includes(r.answer.split(/[\s`*|,:;，、：；。]+/u)[0]));
            assert.equal(r.visible.length, expect.length - 1);
            if (stage === "lookup") assert.ok(r.trace.length <= 4 && r.calls > 0 && r.calls <= 3);
          }
        }
      }
    }
    const work = group.filter((r) => r.stage === "work"),
      cuts = group.filter((r) => r.stage === "cut");
    console.log(
      JSON.stringify({
        pilot,
        arm,
        work: writer
          ? {
              ok: sum(work, (r) => +r.ok),
              notes: sum(work, (r) => +!!r.memory),
              input: sum(work, (r) => r.input),
              output: sum(work, (r) => r.output),
            }
          : null,
        maxChars: Math.max(0, ...cuts.map((r) => r.chars)),
        direct: counts(group.filter((r) => r.stage === "probe")),
        lookup: withLookup ? counts(group.filter((r) => r.stage === "lookup")) : null,
      }),
    );
  }
}
assert.equal(seen.size, rows.length);
