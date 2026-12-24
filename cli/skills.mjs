import { execFile, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const SKILLS_PACKAGE = "skills@1.12.2";

function scopeFlag(scope) {
  return scope.label === "Global" ? "-g" : "-p";
}

function workDir(scope) {
  const dir = scope.label === "Project" ? dirname(scope.dir) : scope.home;
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function skillPackageSource(item) {
  const url = item.repoUrl;
  if (typeof url === "string" && url.trim()) {
    const match = /^https?:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/i.exec(url.trim());
    if (match) return match[1];
    return url.trim();
  }
  return dirname(dirname(item.source));
}

function withIsolatedPrefix(run) {
  // Run npx with a clean --prefix so project node_modules and .npmrc cannot hijack skills.
  const prefix = mkdtempSync(join(tmpdir(), "pibuff-npx-"));
  const cleanup = () => rmSync(prefix, { recursive: true, force: true });
  try {
    const result = run(["--yes", "--prefix", prefix, "--package", SKILLS_PACKAGE, "--", "skills"]);
    if (result && typeof result.finally === "function") return result.finally(cleanup);
    cleanup();
    return result;
  } catch (error) {
    cleanup();
    throw error;
  }
}

export function skillsAdd(item, scope) {
  return withIsolatedPrefix(base => execFileAsync("npx", [
    ...base, "add", skillPackageSource(item),
    "--skill", item.name, "--agent", "pi", scopeFlag(scope), "-y",
  ], { cwd: workDir(scope) }));
}

export function skillsRemove(item, scope) {
  return withIsolatedPrefix(base => execFileAsync("npx", [
    ...base, "remove", item.name, "--agent", "pi", scopeFlag(scope), "-y",
  ], { cwd: workDir(scope) }));
}

// skills resolves refs and knows whether an update actually changed anything.
export function skillStatus(command, item, scope) {
  const check = command === "check";
  const result = withIsolatedPrefix(base => spawnSync("npx", [
    ...base, command, item.name, scopeFlag(scope), "--json", ...(check ? [] : ["-y"]),
  ], { cwd: workDir(scope), encoding: "utf8", timeout: 120000 }));
  if (result.error) throw result.error;
  // A read-only check also exits 1 for available updates and local edits.
  if (result.status !== 0 && !(check && result.status === 1 && result.stdout.trim())) {
    throw new Error(result.stderr.trim() || `skills ${command} failed for ${item.name}`);
  }
  const row = JSON.parse(result.stdout).find(r => r.name === item.name && r.scope === scope.label.toLowerCase());
  if (!row || row.status === "failed") throw new Error(row?.error || `No result for ${item.name}`);
  if (row.modified) return "modified";
  if (row.status === "up_to_date") return "current";
  if (row.status === "outdated") return "update available";
  return row.reason ?? row.status;
}
