import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { join } from "node:path";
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
    ...base, "remove", item.name, scopeFlag(scope), "-y",
  ], { cwd: workDir(scope) }));
}

export function skillsUpdate(item, scope) {
  return withIsolatedPrefix(base => execFileSync("npx", [
    ...base, "update", item.name, scopeFlag(scope), "-y",
  ], { cwd: workDir(scope), stdio: "pipe", timeout: 120000 }));
}
