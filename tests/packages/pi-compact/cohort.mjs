import assert from "node:assert/strict";
import { open } from "node:fs/promises";

// Check source IDs before running any extension. A copy, alias or newer
// snapshot of the same session must not count as another session.
export async function checkSources(inputs) {
  const ids = new Set();
  for (const path of inputs) {
    const file = await open(path);
    try {
      let header;
      for await (const line of file.readLines({ autoClose: false })) {
        header = JSON.parse(line);
        break;
      }
      assert.ok(header?.type === "session" && typeof header.id === "string" && header.id);
      assert.ok(!ids.has(header.id), "Repeated session");
      ids.add(header.id);
    } finally {
      await file.close();
    }
  }
  assert.ok(ids.size >= 3, "Provide three distinct historical sessions");
}

export function continuity(runs) {
  const rates = runs.filter(r => r.latestUserScored > 0).map(r => r.latestUserVerbatim / r.latestUserScored);
  return {
    sessions: runs.length, sessionsScored: rates.length,
    meanUserRate: rates.length ? rates.reduce((a, b) => a + b) / rates.length : null,
    worstUserRate: rates.length ? Math.min(...rates) : null,
    sessionsWithColdProbes: runs.filter(r => r.cold > 0).length,
  };
}

export function checkContinuity(runs) {
  const { sessions, sessionsScored, meanUserRate, sessionsWithColdProbes } = continuity(runs);
  assert.ok(sessions && sessionsScored === sessions && sessionsWithColdProbes === sessions,
    "Each session needs user and cold evidence probes");
  const total = key => runs.reduce((n, r) => n + r[key], 0);
  assert.ok(meanUserRate >= .95 && total("latestUserVerbatim") >= .95 * total("latestUserScored"),
    "User continuity under 95% by session or by cut");
}
