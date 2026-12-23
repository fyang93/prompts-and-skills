import { execFile, execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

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

function addArgs(item, scope) {
  return [
    "--yes", "skills", "add", skillPackageSource(item),
    "--skill", item.name, "--agent", "pi", scopeFlag(scope), "-y",
  ];
}

function removeArgs(item, scope) {
  return ["--yes", "skills", "remove", item.name, scopeFlag(scope), "-y"];
}

function updateArgs(item, scope) {
  return ["--yes", "skills", "update", item.name, scopeFlag(scope), "-y"];
}

export function skillsAdd(item, scope) {
  return execFileAsync("npx", addArgs(item, scope), { cwd: workDir(scope) });
}

export function skillsRemove(item, scope) {
  return execFileAsync("npx", removeArgs(item, scope), { cwd: workDir(scope) });
}

export function skillsUpdate(item, scope) {
  return execFileSync("npx", updateArgs(item, scope), { cwd: workDir(scope), stdio: "pipe", timeout: 120000 });
}
