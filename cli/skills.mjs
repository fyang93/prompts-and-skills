import { execFile } from "node:child_process";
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

async function withIsolatedPrefix(run) {
  // Run npx with a clean --prefix so project node_modules and .npmrc cannot hijack skills.
  const prefix = mkdtempSync(join(tmpdir(), "pibuff-npx-"));
  try {
    return await run(["--yes", "--prefix", prefix, "--package", SKILLS_PACKAGE, "--", "skills"]);
  } finally {
    rmSync(prefix, { recursive: true, force: true });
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
export async function skillStatus(command, item, scope) {
  const check = command === "check";
  const { stdout, stderr, code } = await withIsolatedPrefix(base => execFileAsync("npx", [
    ...base, command, item.name, scopeFlag(scope), "--json", ...(check ? [] : ["-y"]),
  ], { cwd: workDir(scope), timeout: 120000 }).catch(error => {
    // skills check exits 1 for available updates as well as failures.
    if (error.code === 1 && error.stdout) return error;
    throw error;
  }));
  let rows;
  try { rows = JSON.parse(stdout); }
  catch { throw new Error(stderr.trim() || `Invalid JSON from skills ${command}`); }
  const row = rows.find(r => r.name === item.name && r.scope === scope.label.toLowerCase());
  if (!row || row.status === "failed" || (code && !check)) {
    throw new Error(row?.error || rows[0]?.error || stderr.trim() || `skills ${command} failed for ${item.name}`);
  }
  if (row.status === "up_to_date") return "current";
  if (row.status === "outdated" || row.status === "missing") return "update available";
  return row.reason ?? row.status;
}
