// Only export aggregates and per-attempt costs, never site data, prompts or replies.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { summarize } from "./metrics.mjs";

const rows = process.argv.slice(2).flatMap(path =>
  readFileSync(path, "utf8").trim().split("\n").map(JSON.parse));
assert.ok(rows.length, "Supply paired JSONL files");
const phases = ["idle", "resume", "first", "continuous"];
const arms = ["lean", "guided", "lite"];
const first = rows[0];
const seeds = [...new Set(rows.map(r => r.iteration))].sort((a, b) => a - b);
assert.equal(rows.length, seeds.length * phases.length * arms.length, "Incomplete or duplicate trials");
for (const r of rows) {
  for (const k of ["baseline", "model", "thinking", "piVersion", "chrome", "codemode"]) {
    assert.equal(r[k], first[k], "Mixed " + k);
  }
  assert.ok(r.complete && r.rounds > 0 && r.tokens > 0, "Incomplete usage");
  assert.equal(r.tokens, r.calls.reduce((sum, c) => sum + c.total, 0));
  assert.equal(r.success, !r.failure && Object.values(r.checks).every(Boolean));
}
for (const phase of phases) {
  for (const seed of seeds) {
    const group = rows.filter(r => r.iteration === seed && r.phase === phase);
    assert.deepEqual(group.map(r => r.arm).sort(), arms.toSorted(), "Unpaired trials");
    assert.ok(group.every(r => r.prompt === group[0].prompt), "Different prompts");
  }
}

const totals = arms.map(arm => {
  const all = rows.filter(r => r.arm === arm);
  const tasks = all.filter(r => r.phase !== "idle");
  return [arm, tasks.filter(r => r.success).length + "/" + tasks.length,
    all.reduce((s, r) => s + r.tokens, 0), all.reduce((s, r) => s + r.rounds, 0)];
});
function table(headers, data) {
  return [headers, headers.map(() => "---"), ...data]
    .map(cols => "| " + cols.map(v => v ?? "—").join(" | ") + " |").join("\n");
}
const stats = summarize(rows).sort((a, b) =>
  phases.indexOf(a.phase) - phases.indexOf(b.phase) || arms.indexOf(a.arm) - arms.indexOf(b.arm));

console.log(`# pi-browse 对照与指令消融

${first.model}（${first.thinking}），Pi ${first.piVersion}，codemode=${first.codemode}，
${first.chrome}，lite = ${first.baseline}。[任务、取舍标准与计量口径](README.md)

成功数不计闲置；总消耗计入闲置、缓存、失败尝试和历史。样本有限，只比较这些任务。

${table(["条件", "浏览器任务成功", "总 tokens", "总往返"], totals)}

每成功一次的消耗 = 本阶段全部尝试的消耗 ÷ 成功数。最后各列为单次 tokens / 往返，× 表示未通过。

${table(["阶段", "条件", "成功", "tokens/成功", "往返/成功", ...seeds.map(s => "种子 " + s)],
  stats.map(s => [s.phase, s.arm, s.passed + "/" + s.attempts, s.tokensPerSuccess, s.roundsPerSuccess,
    ...seeds.map(i => {
      const r = rows.find(r => r.iteration === i && r.phase === s.phase && r.arm === s.arm);
      return (r.success ? "" : "× ") + r.tokens + " / " + r.rounds;
    })]))}`);
