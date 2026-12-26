// A run is paired by task and round. Repeats are NOT independent tasks.
export const passed = row => row.review?.pass ?? row.pass;

export function pairs(rows) {
  const arms = [...new Set(rows.map(r => r.arm))];
  if (arms.length < 2 || !arms.includes("ours")) throw Error("Need ours and a comparator");
  const runs = Map.groupBy(rows, r => JSON.stringify([r.id, r.round]));
  for (const run of runs.values()) {
    if (run.length !== arms.length || new Set(run.map(r => r.arm)).size !== arms.length)
      throw Error("Incomplete or duplicate paired attempts");
    if (run.some(r => !r.id || r.round == null || typeof passed(r) !== "boolean" ||
        !Number.isFinite(r.tokens) || r.tokens < 0 || r.profile !== rows[0].profile || r.model !== rows[0].model))
      throw Error("Missing outcome/usage or mixed conditions");
  }
  return { arms, runs: [...runs.values()] };
}

// Equal task weight even with unequal repeat counts. Include failed attempts
// in the numerator, not just jointly successful runs.
export function compareTasks(runs, other) {
  const groups = Map.groupBy(runs, run => run[0].id);
  const tasks = [...groups.keys()].sort().map(id => {
    const rounds = groups.get(id);
    const scores = [];
    for (const arm of ["ours", other]) {
      const rows = rounds.map(run => run.find(r => r.arm === arm));
      scores.push(rows.filter(passed).length / rows.length,
        rows.reduce((total, r) => total + r.tokens, 0) / rows.length);
    }
    return scores;
  });
  const delta = sample => {
    let ok = 0, cost = 0, baseOK = 0, baseCost = 0;
    for (const [a, b, c, d] of sample) {
      ok += a; cost += b; baseOK += c; baseCost += d;
    }
    return {
      successPP: 100 * (ok - baseOK) / sample.length,
      tokensPerSuccessPct: ok && baseOK && baseCost ? 100 * (cost * baseOK / (baseCost * ok) - 1) : null,
    };
  };
  const n = tasks.length;
  const result = {
    other, tasks: n,
    wins: tasks.filter(([a,,b]) => a > b).length,
    losses: tasks.filter(([a,,b]) => a < b).length,
    ...delta(tasks),
  };
  if (n === 1) return result;
  const leaveOneOut = tasks.map((_, i) => delta(tasks.filter((_, j) => j !== i)));
  // Fixed stream for reproducible paired cluster bootstrap. No extrapolation
  // to unseen sites or failure modes absent from the data.
  let seed = 20261226;
  const draw = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return tasks[Math.floor(seed / 2 ** 32 * n)];
  };
  const boot = Array.from({ length: 10000 }, () => delta(tasks.map(draw)));
  function interval(samples, key, tail) {
    const sorted = samples.map(s => s[key]);
    // Do not silently drop resamples with zero successes.
    if (sorted.includes(null)) return null;
    sorted.sort((a, b) => a - b);
    const i = Math.floor(tail * sorted.length);
    return [sorted[i], sorted.at(-i - 1)];
  }
  for (const key of ["successPP", "tokensPerSuccessPct"]) {
    result[key + "LeaveOneOut"] = interval(leaveOneOut, key, 0);
    const band = interval(boot, key, .025);
    // Identical outcomes contain no information on unseen failure rates.
    result[key + "Bootstrap95"] = band && band[0] !== band[1] ? band : null;
  }
  return result;
}
