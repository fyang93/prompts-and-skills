import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("recall-compare.mjs", import.meta.url));
const extensions = fileURLToPath(new URL("../../../packages/pi-compact/extensions", import.meta.url));

test("recall comparison isolates cases, seals both arms and pairs by ID", t => {
  const dir = mkdtempSync(join(tmpdir(), "recall-compare-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const save = (name, rows) => writeFileSync(join(dir, name), rows.map(r => JSON.stringify(r)).join("\n"));
  const run = (...args) => {
    const result = spawnSync(process.execPath, [cli, "cases", extensions, extensions, ...args],
      { cwd: dir, encoding: "utf8" });
    if (result.status !== 0) throw Error(result.stderr);
    return result.stdout.trim();
  };
  const row = (id, log, gold) => ({ id, split: "test", source: "lab", q: "Question " + id, log, term: "pin", gold });
  const validation = { ...row("v", ["flight booking pin AB"], "AB"), split: "validation", source: "travel" };
  const held = [
    row("a", ["pin BK"], "BK"),
    row("b", ["pin cancelled", "new reference GC"], "GC"),
    row("c", ["confirmed QX"], "QX"),
    row("d", ["pin pending"], "UNKNOWN"),
  ];
  save("cases", [validation, ...held]);
  assert.equal(JSON.parse(run("validation")).base.covered, 1);
  const lock = run("seal");
  const pairs = [
    ["d", "UNKNOWN", "GH"], ["c", "UNKNOWN", "UNKNOWN"], ["a", "UNKNOWN", "BK"], ["b", "GC", "UNKNOWN"],
  ].map(([id, base, candidate]) => ({ lock, id, base, candidate }));
  save("answers", pairs);
  const score = JSON.parse(run(lock, "answers"));
  assert.deepEqual(score.counts, { noMatch: 1, otherMessage: 1, sameMessage: 1, unknown: 1 });
  assert.deepEqual(score.decisions, { wins: 1, losses: 2 });
  assert.equal(score.candidate.wrong, 1);
  assert.equal(score.candidate.abstained, 2);
  save("answers", pairs.slice(1));
  assert.throws(() => run(lock, "answers"), /Incomplete pairs/);
  save("cases", [{ ...validation, term: "flight" }, ...held]);
  assert.throws(() => run(lock), /Lock mismatch/);
  save("cases", [{ ...validation, source: "Lab" }, ...held]);
  assert.throws(() => run("seal"), /Cross-split reuse/);
  const prefix = "one two three four five six seven eight nine";
  save("cases", [{ ...validation, log: [prefix + " AB"] }, row("x", [prefix + " CD"], "CD")]);
  assert.throws(() => run("seal"), /Near-duplicate/);
});
