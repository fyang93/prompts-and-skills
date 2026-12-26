import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkContinuity, checkSources, continuity } from "./cohort.mjs";

test("snapshots with different paths are not independent sessions", async t => {
  const dir = await mkdtemp(join(tmpdir(), "compact-sources-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const paths = await Promise.all(["a", "b", "c", "a"].map(async (id, i) => {
    const path = join(dir, i + ".jsonl");
    await writeFile(path, JSON.stringify({ type: "session", id }) + "\n");
    return path;
  }));
  await checkSources(paths.slice(0, 3));
  await assert.rejects(checkSources(paths));
});

test("neither a long branch nor many short branches can mask lost requests", () => {
  const hit = (n, correct = n) => ({ cold: 1, latestUserScored: n, latestUserVerbatim: correct });
  const skew = [hit(100), hit(2), hit(1, 0)];
  assert.equal(continuity(skew).meanUserRate, 2/3);
  assert.throws(() => checkContinuity(skew));
  assert.throws(() => checkContinuity([hit(100, 90), hit(1), hit(1)]));
  assert.throws(() => checkContinuity([hit(40), hit(0), hit(1)]));
  assert.throws(() => checkContinuity([hit(40), { ...hit(1), cold: 0 }, hit(1)]));
  checkContinuity([hit(40, 38), hit(2), hit(1)]);
});
