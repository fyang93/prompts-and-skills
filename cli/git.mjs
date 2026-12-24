import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function gitEnv() {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
  // A caller inside a hook or worktree must not redirect operations to its repository.
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE", "GIT_SHALLOW_FILE"]) delete env[key];
  return env;
}

function gitArgs(args) {
  return ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args];
}

export function git(cwd, ...args) {
  return execFileSync("git", gitArgs(args), {
    cwd, env: gitEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30000,
  }).trimEnd();
}

export async function gitAsync(cwd, args, signal) {
  const { stdout } = await execFileAsync("git", gitArgs(args), {
    cwd, env: gitEnv(), encoding: "utf8", timeout: 30000, signal,
  });
  return stdout.trimEnd();
}
