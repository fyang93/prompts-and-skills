import test from "node:test";
import assert from "node:assert/strict";
import { compareTasks, pairs } from "../bench/paired.mjs";

const round = (id, n, pass) => ["ours", "lite", "access", "previous"].map(arm => ({
  id, arm, round: n, tokens: arm === "ours" ? (pass ? 10 : 50) : 100,
  pass: true, review: { pass: arm !== "ours" || pass },
}));

test("pair by task/round across all arms, without dropping or duplicating failures", () => {
  const a = round("a", 1, true);
  const b = round("b", 1, false);
  const { runs } = pairs([...a, ...b.reverse(), ...round("a", 2, true)]);
  const scores = compareTasks(runs, "lite");
  assert.equal(scores.tasks, 2);
  assert.equal(scores.losses, 1);
  assert.equal(scores.successPP, -50);
  assert.equal(scores.tokensPerSuccessPct, -40);
  assert.deepEqual(scores.successPPLeaveOneOut, [-100, 0]);
  assert.deepEqual(scores.successPPBootstrap95, [-100, 0]);
  assert.equal(scores.tokensPerSuccessPctBootstrap95, null);
  assert.equal(compareTasks(pairs(b).runs, "access").tokensPerSuccessPct, null);
});

test("mixed, incomplete and duplicated attempts cannot support a comparison", () => {
  const a = round("a", 1, true);
  const b = round("b", 1, true);
  assert.throws(() => pairs([...a, ...b.slice(1)]));
  for (const patch of [{ arm: "access" }, { profile: "keyless" }, { model: "other" }, { tokens: null }])
    assert.throws(() => pairs([...a, { ...b[0], ...patch }, ...b.slice(1)]));
});
