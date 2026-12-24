import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fingerprint, inspect, readJson, updateFile } from "./files.mjs";
import { git, gitAsync } from "./git.mjs";
import { installation } from "./install.mjs";
import { gitRepository } from "./packages.mjs";
import { skillsUpdate } from "./skills.mjs";

const packageManagers = {
  npm: {
    command: "npm",
    args: ["install", "--no-save", "--omit=dev", "--legacy-peer-deps", "--no-audit", "--no-fund"],
    lockfiles: new Set(["? package-lock.json"]),
  },
  pnpm: {
    command: "pnpm",
    args: [
      "install", "--prod", "--config.auto-install-peers=false",
      "--config.strict-peer-dependencies=false", "--config.strict-dep-builds=false",
    ],
    lockfiles: new Set(["? pnpm-lock.yaml"]),
  },
  bun: {
    command: "bun",
    args: ["install", "--omit=dev", "--omit=peer"],
    lockfiles: new Set(["? bun.lock", "? bun.lockb"]),
  },
};

function packageManagerName(configured) {
  if (configured === undefined) return "npm";
  if (!Array.isArray(configured) || !configured.length) {
    if (Array.isArray(configured)) return "npm";
    throw new Error("Invalid npmCommand setting");
  }
  const [command, ...args] = configured;
  if (typeof command !== "string" || !command || args.some(arg => typeof arg !== "string")) {
    throw new Error("Invalid npmCommand: expected non-empty command array");
  }
  const normalize = name => basename(name).replace(/\.(cmd|exe)$/i, "");
  const supported = new Set(Object.keys(packageManagers));
  const direct = normalize(command);
  const sep = args.lastIndexOf("--");
  let chosen;
  if (sep >= 0 && args[sep + 1]) {
    chosen = normalize(args[sep + 1]);
  } else if (supported.has(direct)) {
    chosen = direct;
  } else {
    const wrapped = [...new Set(args.map(normalize).filter(name => supported.has(name)))];
    if (wrapped.length > 1) {
      throw new Error(`Ambiguous npmCommand package managers: ${wrapped.join(", ")}`);
    }
    chosen = wrapped[0] ?? direct;
  }
  if (!supported.has(chosen)) {
    throw new Error(`Unsupported npmCommand package manager: ${chosen}`);
  }
  return chosen;
}

function packageManager(scope) {
  // A project can choose a known manager, never its executable path, wrapper or flags.
  const globalDir = scope.globalDir ?? scope.dir;
  if (scope.dir !== globalDir) {
    const local = readJson(join(scope.dir, "settings.json")).npmCommand;
    if (Array.isArray(local) && local.length === 1 && typeof local[0] === "string" &&
        Object.hasOwn(packageManagers, local[0])) return packageManagers[local[0]];
  }
  const settings = readJson(join(globalDir, "settings.json"));
  return packageManagers[packageManagerName(settings.npmCommand)];
}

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
  const repo = gitRepository(source);
  let path = scope.dir;
  for (const part of ["git", ...repo.path.split("/")]) {
    path = join(path, part);
    if (!inspect(path)?.isDirectory()) return { done: { path, status: "missing checkout" } };
  }
  if (!inspect(join(path, ".git"))?.isDirectory() ||
      realpathSync(git(path, "rev-parse", "--show-toplevel")) !== realpathSync(path)) {
    return { done: { path, status: "unknown" } };
  }
  const originUrl = git(path, "config", "--local", "--get-all", "remote.origin.url");
  const origin = gitRepository(originUrl);
  if (origin?.ref || origin?.path.toLowerCase() !== repo.path.toLowerCase()) {
    return { done: { path, status: "different source" } };
  }
  const piMarker = join(dirname(path), "." + basename(path) + ".pi-update-incomplete");
  if (inspect(piMarker)) return { done: { path, status: "incomplete update (repair with Pi)" } };
  const pm = packageManager(scope);
  const lines = git(path, "status", "--porcelain=v2", "--branch", "--ahead-behind", "--untracked-files=normal",
    "--ignore-submodules=none").split("\n");
  // The active package manager's install can leave an untracked lockfile. Never clean or overwrite it.
  if (lines.some(line => !line.startsWith("# ") && !pm.lockfiles.has(line))) {
    return { done: { path, status: "modified" } };
  }
  const field = key => lines.find(line => line.startsWith("# branch." + key + " "))?.split(" ")[2];
  const branch = field("head");
  if (branch === "(detached)") return { done: { path, status: "pinned" } };
  if (!branch || field("upstream") !== "origin/" + branch) return { done: { path, status: "unknown upstream" } };
  const head = field("oid");
  const tracking = git(path, "rev-parse", "--verify", "refs/remotes/origin/" + branch);
  const url = "https://" + repo.path;
  // Keep our own journal: Pi's marker authorizes a destructive git clean on retry.
  const marker = join(path, ".git", "pibuff-update.json");
  const state = { path, source, originUrl, branch, head, tracking, url, marker, manager: pm.command };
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
  if (field("ab") !== "+0") return { done: { path, status: "modified" } };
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

export function checkUpdate(item, scope, expected) {
  const state = installation(item, scope);
  if (state.error) throw state.error;
  if (state.status === "registered") {
    if (!state.managed) return { ...state, status: "externally managed" };
    return checkout(scope, state.registeredSource, expected);
  }
  if (item.kind === "skills" && state.skillsManaged && state.status === "update available") {
    return state;
  }
  if (state.status === "update available" && !state.managed) {
    return { ...state, status: "update available (externally managed)" };
  }
  if (item.kind !== "packages" && state.status === "update available") {
    return { ...state, targetHash: fingerprint(item.source) };
  }
  return state;
}

export async function checkUpdateAsync(item, scope, expected) {
  const state = installation(item, scope);
  if (state.error) throw state.error;
  if (state.status === "registered") {
    if (!state.managed) return { ...state, status: "externally managed" };
    return checkoutAsync(scope, state.registeredSource, expected);
  }
  if (item.kind === "skills" && state.skillsManaged && state.status === "update available") {
    return state;
  }
  if (state.status === "update available" && !state.managed) {
    return { ...state, status: "update available (externally managed)" };
  }
  if (item.kind !== "packages" && state.status === "update available") {
    return { ...state, targetHash: fingerprint(item.source) };
  }
  return state;
}

function changed(state, plan) {
  if (state.status !== "update available" && state.status !== "incomplete update") return "skipped: " + state.status;
  for (const key of ["status", "path", "source", "originUrl", "branch", "head", "tracking", "remote", "manager", "targetHash", "skillsManaged"]) {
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
    if (after.status !== "current") {
      throw new Error(`npx skills did not update ${item.name} (${after.status})`);
    }
    return "updated";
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
  const pkg = readJson(join(path, "package.json"));
  if (Object.keys(pkg.dependencies ?? {}).length || Object.keys(pkg.optionalDependencies ?? {}).length) {
    inspect(join(path, "node_modules"));
    const pm = packageManagers[state.manager];
    execFileSync(pm.command, pm.args, { cwd: path, stdio: "pipe", timeout: 120000 });
  }
  rmSync(marker);
  return "updated";
}
