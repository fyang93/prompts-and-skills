import { randomUUID } from "node:crypto";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fingerprint, inspect, readJson, updateFile } from "./files.mjs";
import { git, gitAsync } from "./git.mjs";
import { installation } from "./install.mjs";
import { installDependencies, localCheckout } from "./packages.mjs";
import { skillsUpdate } from "./skills.mjs";

function fetchTip(path, url, branch) {
  // No destination ref: do not advance origin/<branch> before a successful merge.
  git(path, "fetch", "--no-tags", "--no-recurse-submodules", url, "refs/heads/" + branch);
  return git(path, "rev-parse", "--verify", "FETCH_HEAD^{commit}");
}

function fastForward(path, from, to) {
  try {
    git(path, "merge-base", "--is-ancestor", from, to);
    return true;
  } catch (error) {
    if (error.status === 1) return false;
    throw error;
  }
}

function parseLsRemote(output, ref) {
  for (const line of output.split("\n")) {
    const [oid, name] = line.trim().split(/\s+/);
    if (name === ref && /^[a-f0-9]{40,64}$/.test(oid)) return oid;
  }
}

async function fetchTipAsync(path, url, branch) {
  await gitAsync(path, "fetch", "--no-tags", "--no-recurse-submodules", url, "refs/heads/" + branch);
  return gitAsync(path, "rev-parse", "--verify", "FETCH_HEAD^{commit}");
}

async function fastForwardAsync(path, from, to) {
  try {
    await gitAsync(path, "merge-base", "--is-ancestor", from, to);
    return true;
  } catch (error) {
    if (error.code === 1 || error.status === 1) return false;
    throw error;
  }
}

function prepareCheckout(scope, source, expected) {
  const checkout = localCheckout(scope, source);
  if (checkout.status) return { done: checkout };
  const { path, originUrl, branch, head, tracking, url } = checkout;
  // Keep our own journal: Pi's marker authorizes a destructive git clean on retry.
  const marker = join(path, ".git", "pibuff-update.json");
  const state = { path, source, originUrl, branch, head, tracking, url, marker, manager: checkout.manager };
  if (inspect(marker)) {
    const pending = readJson(marker);
    const { remote } = pending;
    if (pending.source !== source || pending.originUrl !== originUrl || pending.branch !== branch ||
        !/^[a-f0-9]{40,64}$/.test(remote) || (head !== remote && head !== pending.head) ||
        (tracking !== remote && tracking !== pending.tracking) ||
        (head === remote && !fastForward(path, tracking, remote))) {
      return { done: { path, status: "incomplete update (checkout changed)" } };
    }
    if (head === remote) {
      return { done: { ...state, remote, status: "incomplete update" } };
    }
    if (tracking !== pending.tracking) {
      return { done: { path, status: "incomplete update (checkout changed)" } };
    }
    // Pre-merge journal: HEAD and tracking ref never moved, so fall through to replan cleanly.
  }
  if (checkout.ahead) return { done: { path, status: "modified" } };
  if (expected) return { done: { ...state, remote: expected, status: "update available" } };
  return { state };
}

function checkout(scope, source, expected) {
  const prepared = prepareCheckout(scope, source, expected);
  if (prepared.done) return prepared.done;
  const state = prepared.state;
  const { path, url, branch, head, tracking } = state;

  // Fast path: if remote tip matches HEAD, skip temp bare clone and fetch.
  const ref = "refs/heads/" + branch;
  try {
    const tip = parseLsRemote(git(path, "ls-remote", "--heads", url, ref), ref);
    if (tip && tip === head) return { ...state, remote: tip, status: "current" };
  } catch {
    // Fall through to full fetch so errors match existing behavior.
  }

  // A different tip need not be newer. Borrow local objects read-only and
  // fetch into a disposable repository, never into the installation for check.
  const tmp = mkdtempSync(join(tmpdir(), "pibuff-check-"));
  try {
    git(tmpdir(), "clone", "--bare", "--shared", "--no-tags", path, tmp);
    const remote = fetchTip(tmp, url, branch);
    if (!fastForward(tmp, tracking, remote)) return { path, status: "not a fast-forward" };
    return { ...state, remote, status: head === remote ? "current" : "update available" };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function checkoutAsync(scope, source, expected) {
  const prepared = prepareCheckout(scope, source, expected);
  if (prepared.done) return prepared.done;
  const state = prepared.state;
  const { path, url, branch, head, tracking } = state;

  const ref = "refs/heads/" + branch;
  try {
    const tip = parseLsRemote(await gitAsync(path, "ls-remote", "--heads", url, ref), ref);
    if (tip && tip === head) return { ...state, remote: tip, status: "current" };
  } catch {
    // Fall through to full fetch so errors match existing behavior.
  }

  const tmp = mkdtempSync(join(tmpdir(), "pibuff-check-"));
  try {
    await gitAsync(tmpdir(), "clone", "--bare", "--shared", "--no-tags", path, tmp);
    const remote = await fetchTipAsync(tmp, url, branch);
    if (!await fastForwardAsync(tmp, tracking, remote)) return { path, status: "not a fast-forward" };
    return { ...state, remote, status: head === remote ? "current" : "update available" };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function planUpdate(item, scope, expected, inspectCheckout) {
  const state = installation(item, scope);
  if (state.error) throw state.error;
  if (state.status === "registered") {
    if (!state.managed) return { ...state, status: "externally managed" };
    return inspectCheckout(scope, state.registeredSource, expected);
  }
  if (state.ref && ["current", "update available", "removed upstream"].includes(state.status)) {
    return { ...state, status: "pinned" };
  }
  if (state.status === "update available" && !state.managed) {
    return { ...state, status: "update available (externally managed)" };
  }
  if (state.status === "update available") {
    return { ...state, installedHash: fingerprint(state.path), targetHash: fingerprint(item.source) };
  }
  return state;
}

export function checkUpdate(item, scope, expected) {
  return planUpdate(item, scope, expected, checkout);
}

export async function checkUpdateAsync(item, scope, expected) {
  return planUpdate(item, scope, expected, checkoutAsync);
}

function changed(state, plan) {
  if (state.status !== "update available" && state.status !== "incomplete update") return "skipped: " + state.status;
  for (const key of ["status", "path", "source", "originUrl", "branch", "head", "tracking", "remote", "manager", "targetHash", "installedHash", "skillsManaged"]) {
    if (state[key] !== plan[key]) return "skipped: changed since confirmation";
  }
}

export function update(item, scope, plan) {
  const state = checkUpdate(item, scope, plan.remote);
  const reason = changed(state, plan);
  if (reason) return reason;
  if (item.kind === "skills" && state.skillsManaged) {
    skillsUpdate(item, scope);
    const after = checkUpdate(item, scope);
    // skills resolves the live upstream independently of our catalog. Report
    // a changed, lock-verified installation even if the two snapshots differ.
    if (after.path === state.path && after.skillsManaged &&
        (after.status === "current" || after.status === "update available")) {
      const actual = fingerprint(after.path);
      if (actual === state.targetHash) return "updated";
      if (actual !== state.installedHash) {
        return `updated (installed content ${actual.slice(0, 12)} differs from catalog ${state.targetHash.slice(0, 12)}; run check again)`;
      }
    }
    throw new Error(`npx skills did not update ${item.name} (${after.status})`);
  }
  if (item.kind !== "packages") {
    return updateFile(item, state) === false ? "skipped: changed since confirmation" : "updated";
  }

  const { path, source, originUrl, head, tracking, remote, url, branch, marker } = state;
  if (head !== remote) {
    if (fetchTip(path, url, branch) !== remote) throw new Error("Upstream changed during update");
    if (!fastForward(path, head, remote) || (head !== tracking && !fastForward(path, tracking, remote))) {
      return "skipped: not a fast-forward";
    }
    const skipped = changed(checkUpdate(item, scope, remote), plan);
    if (skipped) return skipped;
    inspect(join(path, "node_modules"));
    const tempMarker = marker + "." + randomUUID();
    try {
      writeFileSync(tempMarker, JSON.stringify({ source, originUrl, branch, head, tracking, remote }), { flag: "wx" });
      renameSync(tempMarker, marker);
    } finally {
      rmSync(tempMarker, { force: true });
    }
    git(path, "merge", "--ff-only", "--no-overwrite-ignore", remote);
    if (git(path, "rev-parse", "HEAD") !== remote) throw new Error("Not a fast-forward");
  }
  if (tracking !== remote) {
    git(path, "update-ref", "--no-deref", "refs/remotes/origin/" + branch, remote, tracking);
  }
  installDependencies(path, state.manager);
  rmSync(marker);
  return "updated";
}
