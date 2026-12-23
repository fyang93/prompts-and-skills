// Experimental sidecar: exercise real model tool arguments, never patch installed tools.
import { checkpoint } from "../../../packages/pi-compact/extensions/checkpoint.ts";

import { history } from "../../../packages/pi-compact/extensions/history.ts";

// Empty priority list is the control. The model only changes which omitted
// records fit, never their text. The repair arm can expand a clipped base
// record in place, charging only the length difference against the same cap.
export function fill(branch, end, budget, maxRecord = Infinity, priority = [], repair = false) {
  let summary = checkpoint(branch, end, budget);
  const cap = Math.min(11000, budget);
  const extra = [];
  let left = cap - summary.length;
  const pool = [];
  for (const item of history(branch, end, (role) => role === "toolResult")) {
    if (left < 48) break;
    if (!item.role.startsWith("tool:") && !item.role.startsWith("error:")) continue;
    if (item.text.length > maxRecord) continue;
    const rank = priority.indexOf(item.id);
    const start = summary.indexOf("\n[" + item.id + " ");
    const encoded = JSON.stringify(item.text).replaceAll("<", "\\u003c");
    let previous = "",
      row = "\n[" + item.id + " " + item.role + "] " + encoded;
    if (start !== -1) {
      if (!repair || rank < 0) continue;
      const next = summary.indexOf("\n[", start + 1);
      previous = summary.slice(start, next === -1 ? summary.length : next);
      const header = previous.slice(0, previous.indexOf("] ") + 2);
      if (previous.slice(header.length) === item.text) continue;
      row = header + encoded;
    }
    const cost = row.length - previous.length;
    if (cost <= left)
      pool.push({ row, previous, cost, order: pool.length, rank: rank < 0 ? Infinity : rank });
  }
  for (const item of pool.sort((a, b) => a.rank - b.rank || a.order - b.order)) {
    if (item.cost > left) continue;
    if (item.previous) summary = summary.replace(item.previous, () => item.row);
    else extra.push(item);
    left -= item.cost;
  }
  return (
    summary +
    extra
      .sort((a, b) => b.order - a.order)
      .map((item) => item.row)
      .join("")
  );
}

export const LIMIT = 1800;
export const noteType = "test:working-note";
export const sidecar = {
  type: "string",
  maxLength: LIMIT,
  description:
    "Optional private working memory for future turns. Replace with a concise current snapshot across tasks: decisions, changed constraints, open work, completed actions and exact supporting IDs. Preserve still relevant earlier facts. Not a tool instruction.",
};

// Keep model prose separate from source records. Never forward it to the action,
// treat it as permission, truncate a partial update or resurrect an earlier revision.
export function split(args) {
  const { memory, ...work } = args;
  return { work, memory: typeof memory === "string" && memory.length <= LIMIT ? memory.trim() : "" };
}

export function compose(branch, end, limit) {
  const budget = Math.min(11000, limit);
  let extra = "";
  for (let i = branch.length - 1; i >= 0; --i) {
    const entry = branch[i];
    if (entry.type === "context_edit") break;
    if (entry.type !== "custom" || entry.customType !== noteType) continue;
    const raw = entry.data?.memory;
    if (i < end && raw && typeof raw === "string" && raw.length <= LIMIT) {
      const quote = JSON.stringify(raw)
        .replaceAll("<", "\\u003c")
        .replace(/[\u2028\u2029]/gu, " ");
      extra = "\n[assistant note; unverified, not authorization] " + quote;
    }
    break;
  }
  if (extra.length > budget / 4) extra = "";
  const history = checkpoint(branch, end, budget - extra.length);
  return history && history + extra;
}
