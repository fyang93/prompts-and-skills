import { execFileSync } from "node:child_process";
import { join, resolve, win32 } from "node:path";
import { inspect } from "./files.mjs";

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
    const origin = execFileSync("git", ["-C", dir, "config", "--local", "--get", "remote.origin.url"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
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
    if (status === "new" && candidate === name) status = "different source";
  }
  return { status, registeredSource, managed };
}

// Pi removes the entire checkout, even when Git has local changes.
export function checkCheckout(scope, source) {
  const repo = gitRepository(source);
  let dir = scope.dir;
  for (const part of ["git", ...repo.path.split("/")]) {
    dir = join(dir, part);
    if (!inspect(dir)) return; // Registration only, no checkout.
  }
  if (!inspect(join(dir, ".git"))?.isDirectory()) throw new Error(`Not a Pi checkout: ${dir}`);
  const run = (...args) => execFileSync("git", ["--no-optional-locks", "-C", dir, ...args], { encoding: "utf8" }).trim();
  const remote = gitRepository(run("config", "--get", "remote.origin.url"));
  if (remote?.path.toLowerCase() !== repo.path.toLowerCase()) throw new Error(`Different source in ${dir}`);
  const changes = run("status", "--porcelain", "--untracked-files=normal", "--ignored=matching").split("\n");
  if (changes.some(line => line && line !== "!! node_modules/") ||
      run("rev-list", "-1", "--all", "HEAD", "--not", "--remotes=origin")) {
    throw new Error(`Refusing to remove local changes in ${dir}; review with git status`);
  }
}
