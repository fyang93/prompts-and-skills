import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, win32 } from "node:path";
import { promisify } from "node:util";
import { git as runGit, gitAsync } from "./git.mjs";
import { inspect, readJson } from "./files.mjs";

const exec = promisify(execFile);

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

// Share only the remote response within one check. Local HEAD and tracking
// branch are read again after the catalog refresh, independently for each scope.
export function packageTips(signal) {
  const requests = new Map();
  return (url, ref) => {
    const key = url + "\n" + ref;
    if (!requests.has(key)) requests.set(key, gitAsync(tmpdir(), ["ls-remote", url, ref], signal));
    return requests.get(key);
  };
}

// Pi has no CLI check command. Compare only the installed commit and the
// upstream tip; Pi itself resolves configured refs and performs all writes.
export async function packageStatusForUpdate(scope, source, lookup = packageTips()) {
  const repo = gitRepository(source);
  const path = join(scope.dir, "git", repo.path);
  if (inspect(join(dirname(path), "." + repo.name + ".pi-update-incomplete"))) return "incomplete update";
  if (repo.ref) return "ref managed by Pi";
  if (!inspect(join(path, ".git"))) return "missing checkout";
  const head = runGit(path, "rev-parse", "HEAD");
  let branch;
  try { branch = runGit(path, "rev-parse", "--abbrev-ref", "@{upstream}"); }
  catch { return "unknown upstream"; }
  if (!branch.startsWith("origin/")) return "unknown upstream";
  // Do not invoke an arbitrary remote helper from the project's Git config.
  const url = /^(git:)?(ssh:\/\/|git@)/.test(source) ? "ssh://git@" : "https://";
  const remote = await lookup(url + repo.path, "refs/heads/" + branch.slice(7));
  if (!remote) return "unknown upstream";
  return remote.split(/\s/)[0] === head ? "current" : "update available";
}

export async function runPi(action, scope, source) {
  const local = scope.label === "Project";
  const flags = local ? ["--approve"] : ["--no-approve"];
  if (local && action !== "update") flags.unshift("--local");
  const options = { cwd: local ? dirname(scope.dir) : process.cwd() };
  // pi update has no --local: it updates matching global registrations too.
  // Give it an empty global package list without editing the user's settings.
  let temp;
  try {
    if (local && action === "update") {
      const settings = readJson(join(scope.globalDir, "settings.json"));
      temp = mkdtempSync(join(tmpdir(), "pibuff-pi-"));
      writeFileSync(join(temp, "settings.json"), JSON.stringify({ ...settings, packages: [] }), { mode: 0o600 });
      options.env = { ...process.env, PI_CODING_AGENT_DIR: temp };
    }
    const { stdout, stderr } = await exec("pi", [action, ...flags, source], options);
    return [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true });
  }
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
        if (registeredSource) return { status: "unknown" };
        // A project autoload override can refer to the global install, not a second copy.
        if (remote && scope?.label === "Project" && spec.autoload === false) {
          const { packages = [] } = readJson(join(scope.globalDir, "settings.json"));
          if (packages.some(pkg => gitRepository(pkg.source ?? pkg)?.path.toLowerCase() === target)) {
            return { status: "managed by Global", managed: false };
          }
        }
        registeredSource = entry;
        managed = !!remote;
        status = Array.isArray(spec.extensions) && !spec.extensions.length ? "disabled" : "registered";
      }
    } else if (entry.startsWith("npm:")) {
      // Pi loads Git and npm identities separately. Flag the unscoped npm
      // edition as a conflict without claiming it for Git updates/removal.
      candidate = npm.exec(entry.replace(/^npm:pi-buff-/, "npm:pi-"))?.[1];
    } else {
      // win32.basename accepts both slash styles without resolving the path.
      candidate = win32.basename(entry);
    }
    if (status === "new" && candidate?.toLowerCase() === name.toLowerCase()) status = "different source";
  }
  return { status, registeredSource, managed };
}
