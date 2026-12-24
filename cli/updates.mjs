import { fingerprint, updateFile } from "./files.mjs";
import { installation } from "./install.mjs";
import { packageStatusForUpdate, runPi } from "./packages.mjs";
import { skillStatus } from "./skills.mjs";

function updateTarget(item, scope) {
  const state = installation(item, scope);
  if (state.error) throw state.error;
  if (state.managed === false && state.status !== "managed by Global") {
    return { ...state, status: "externally managed" };
  }
  if (item.kind === "prompts" && state.status === "update available") {
    return { ...state, targetHash: fingerprint(item.source) };
  }
  return state;
}

export async function checkUpdate(item, scope, lookup) {
  const state = updateTarget(item, scope);
  // Keep the installation identity for the post-confirmation recheck.
  if (state.status === "registered") state.updateStatus = await packageStatusForUpdate(scope, state.registeredSource, lookup);
  if (state.status === "installed") state.updateStatus = await skillStatus("check", item, scope);
  return state;
}

export async function update(item, scope, plan) {
  const state = updateTarget(item, scope);
  if (state.status !== plan.status || state.path !== plan.path ||
      state.registeredSource !== plan.registeredSource || state.targetHash !== plan.targetHash) {
    return "skipped: changed since confirmation";
  }
  if (state.status === "installed") return skillStatus("update", item, scope);
  if (state.status === "registered") return await runPi("update", scope, state.registeredSource) || "Pi update completed";
  if (state.status === "update available" && updateFile(item, state)) return "updated";
  return "skipped: changed since confirmation";
}
