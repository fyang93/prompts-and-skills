// Offline last-cut ablation. Same branch and earlier model choices in all arms.
// A pair of visible IDs is NOT a semantic score.
import { fill } from "./memory.mjs";

export function coverage(branch, end, offered, priority, probes) {
  const count = (order) => {
    const summary = fill(branch, end, 11000, 480, order);
    return probes.filter((p) => p.expect.slice(1).every((id) => summary.includes(id))).length;
  };
  const full = (retained) =>
    probes.map((p) =>
      p.expect.slice(1).every((id) =>
        branch.slice(0, end).some((e) => {
          if (e.type !== "message" || e.message.role !== "toolResult") return false;
          const text = e.message.content.map((b) => b.text).join("\n");
          return (
            text.includes(id) &&
            (retained.includes(text) || retained.includes(JSON.stringify(text).replaceAll("<", "\\u003c")))
          );
        }),
      ),
    );
  const candidates = [...new Set(offered)];
  let state = 20261223;
  function shuffled() {
    const refs = candidates.slice();
    for (let i = refs.length - 1; i > 0; i--) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const j = Math.floor((state / 2 ** 32) * (i + 1));
      [refs[i], refs[j]] = [refs[j], refs[i]];
    }
    return refs.slice(0, priority.length);
  }
  const trials = Array.from({ length: 200 }, () => count(shuffled()));
  const sourceOrder = branch
    .slice(0, end)
    .filter((e) => candidates.includes(e.id))
    .map((e) => e.id);
  return {
    pairs: probes.length,
    full: full(fill(branch, end, 11000, 480, priority)),
    repaired: full(fill(branch, end, 11000, 480, priority, true)),
    pin: count(priority),
    newest: count([]),
    earliest: count(sourceOrder.slice(0, priority.length)),
    shuffled: trials.reduce((a, b) => a + b, 0) / trials.length,
  };
}
