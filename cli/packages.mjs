import { execFileSync } from "node:child_process";
import { git as runGit } from "./git.mjs";
import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve, win32 } from "node:path";
import { inspect, readJson } from "./files.mjs";

// Keep the host and owner in the identity. A ref can itself contain slashes.
const git = /^(?:git:)?(?:(?:git\+)?(?:https?|ssh):\/\/)?(?:git@)?([\w.-]+\.[\w.-]+)[/:]([\w.-]+)\/([\w.-]+)\/?(?:[@#](\S+))?$/i;
const npm = /^npm:(?:@[^/]+\/)?([^/@]+)(?:@\S+)?$/;

export function gitRepository(source) {
  const match = git.exec(source);
  if (!match) return;
  const [, host, owner, repo, ref] = match;
  const name = repo.replace(/\.git$/i, "");
  if ([host, owner, name].some(part => !part || part === "." || part === "..")) return;
  return { path: [host, owner, name].join("/"), name, ref };
}

const packageManagers = {
  npm: {
    command: "npm",
    args: ["install", "--no-save", "--omit=dev", "--legacy-peer-deps", "--no-audit", "--no-fund"],
    lockfiles: new Set(["package-lock.json"]),
  },
  pnpm: {
    command: "pnpm",
    args: [
      "install", "--prod", "--config.auto-install-peers=false",
      "--config.strict-peer-dependencies=false", "--config.strict-dep-builds=false",
    ],
    lockfiles: new Set(["pnpm-lock.yaml"]),
  },
  bun: {
    command: "bun",
    args: ["install", "--omit=dev", "--omit=peer"],
    lockfiles: new Set(["bun.lock", "bun.lockb"]),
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

export function installDependencies(path, manager) {
  const pkg = readJson(join(path, "package.json"));
  if (Object.keys(pkg.dependencies ?? {}).length || Object.keys(pkg.optionalDependencies ?? {}).length) {
    inspect(join(path, "node_modules"));
    const pm = packageManagers[manager];
    execFileSync(pm.command, pm.args, { cwd: path, stdio: "pipe", timeout: 120000 });
  }
}

// Git status omits assume-unchanged and skip-worktree files. Check the
// content of those files, not the mere presence of an index hint.
function hasHiddenEdits(path) {
  for (const entry of runGit(path, "ls-files", "-svz").split("\0")) {
    if (!/^[a-zS] /.test(entry)) continue;
    const [, mode, oid] = entry.split(" ", 3);
    const file = entry.slice(entry.indexOf("\t") + 1);
    const stat = inspect(join(path, file));
    if (!stat?.isFile() || (stat.mode & 0o100 ? "100755" : "100644") !== mode ||
        runGit(path, "hash-object", "--", file) !== oid) return true;
  }
  return false;
}

// Local checks only: neither confirmation nor removal should require network access.
export function localCheckout(scope, source, { removing = false } = {}) {
  const repo = gitRepository(source);
  const path = join(scope.dir, "git", repo.path);
  let current = scope.dir;
  for (const part of ["git", ...repo.path.split("/")]) {
    current = join(current, part);
    const stat = inspect(current);
    if (!stat) return { path, status: "missing checkout" };
    if (!stat.isDirectory()) return { path, status: "unknown" };
  }
  if (!inspect(join(path, ".git"))?.isDirectory() ||
      realpathSync(runGit(path, "rev-parse", "--show-toplevel")) !== realpathSync(path)) {
    return { path, status: "unknown" };
  }
  const originUrl = runGit(path, "config", "--local", "--get-all", "remote.origin.url");
  const origin = gitRepository(originUrl);
  if (origin?.ref || origin?.path.toLowerCase() !== repo.path.toLowerCase()) {
    return { path, status: "different source" };
  }
  const piMarker = join(dirname(path), "." + basename(path) + ".pi-update-incomplete");
  if (inspect(piMarker)) return { path, status: "incomplete update (repair with Pi)" };
  const lines = runGit(path, "status", "--porcelain=v2", "--branch", "--ahead-behind", "--untracked-files=normal",
    "--ignore-submodules=none", ...(removing ? ["--ignored=matching"] : [])).split("\n");
  // Pi installs can create untracked lockfiles even without dependencies.
  // Only the active manager's root file is an artifact; tracked edits never are.
  const pm = packageManager(scope), locks = [];
  for (const line of lines) {
    if (line.startsWith("# ") || (removing && line === "! node_modules/")) continue;
    const name = line.slice(2);
    if (/^[?!] /.test(line) && pm.lockfiles.has(name) && inspect(join(path, name))?.isFile()) locks.push(name);
    else return { path, status: "modified" };
  }
  const field = key => lines.find(line => line.startsWith("# branch." + key + " "))?.split(" ")[2];
  const branch = field("head");
  if (branch === "(detached)") return { path, status: "pinned" };
  if (!branch || field("upstream") !== "origin/" + branch) return { path, status: "unknown upstream" };
  const head = field("oid");
  const tracking = runGit(path, "rev-parse", "--verify", "refs/remotes/origin/" + branch);
  if (removing) {
    if (inspect(join(path, ".git", "pibuff-update.json"))) return { path, status: "incomplete update" };
    if (inspect(join(path, ".git", "worktrees"))) return { path, status: "linked worktree" };
    if (hasHiddenEdits(path) || runGit(path, "stash", "list", "-1") ||
        runGit(path, "rev-list", "-1", "--branches", "--tags", "--not", "--remotes=origin")) {
      return { path, status: "modified" };
    }
  }
  return { path, originUrl, branch, head, tracking, manager: pm.command, locks, ahead: field("ab") !== "+0", url: "https://" + repo.path };
}

export function packageStatus(item, sources) {
  return packageInfo(item, sources).status;
}

// A local checkout (including a submodule) must prove its own identity.
function localRepository(entry, scope) {
  if (!scope || !entry || entry.startsWith("npm:")) return;
  const dir = resolve(scope.dir, entry.replace(/^~(?=\/|$)/, scope.home));
  try {
    if (!inspect(dir)?.isDirectory() || !inspect(join(dir, ".git")) ||
        !inspect(join(dir, "package.json"))?.isFile()) return;
    const origin = runGit(dir, "config", "--local", "--get", "remote.origin.url");
    return gitRepository(origin.trim());
  } catch {
    return; // Missing Git, untrusted checkout or unreadable origin.
  }
}

export function packageInfo({ name, source }, sources, scope) {
  const target = source.slice("git:".length).toLowerCase();
  let status = "new", registeredSource, managed;
  if (!Array.isArray(sources)) throw new Error("Invalid packages setting");
  for (const spec of sources) {
    const entry = typeof spec === "string" ? spec : spec?.source;
    if (typeof entry !== "string") throw new Error("Invalid package source");
    const remote = gitRepository(entry);
    const repo = remote ?? localRepository(entry, scope);
    let candidate;
    if (repo) {
      candidate = remote ? repo.name.toLowerCase() : win32.basename(entry);
      if (repo.path.toLowerCase() === target) {
        if (repo.ref) return { status: "pinned" };
        if (registeredSource) return { status: "unknown" };
        registeredSource = entry;
        managed = !!remote;
        status = Array.isArray(spec.extensions) && !spec.extensions.length ? "disabled" : "registered";
      }
    } else if (entry.startsWith("npm:")) {
      candidate = npm.exec(entry)?.[1];
    } else {
      // win32.basename accepts both slash styles without resolving the path.
      candidate = win32.basename(entry);
    }
    if (status === "new" && candidate?.toLowerCase() === name.toLowerCase()) status = "different source";
  }
  return { status, registeredSource, managed };
}
