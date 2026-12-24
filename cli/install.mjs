import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileStatus, inspect, installFile, readJson, removeFile } from "./files.mjs";
import { localCheckout, packageInfo } from "./packages.mjs";
import { skillsAdd, skillsRemove } from "./skills.mjs";

export function installationScopes(project = process.cwd(), home = homedir()) {
  const agentDir = process.env.PI_CODING_AGENT_DIR || "~/.pi/agent";
  const globalDir = resolve(agentDir.replace(/^~(?=\/|$)/, home));
  const state = process.env.XDG_STATE_HOME;
  return [
    {
      label: "Project", home, dir: join(project, ".pi"), globalDir,
      agents: resolve(project) === resolve(home) ? null : join(project, ".agents"),
      lock: join(project, "skills-lock.json"),
    },
    {
      label: "Global", home, dir: globalDir, globalDir, agents: join(home, ".agents"),
      lock: join(state ? join(state, "skills") : join(home, ".agents"), ".skill-lock.json"),
    },
  ];
}

// A broken or unsafe entry must not block browsing the rest of the catalog.
// Recheck at install time, not just when the picker was rendered.
export function installation(item, scope) {
  const path = join(scope.dir, "settings.json");
  try {
    inspect(scope.dir);
    const settings = readJson(path);
    if (item.kind === "packages") return { path, ...packageInfo(item, settings.packages ?? [], scope) };
    if (!["skills", "prompts"].includes(item.kind) || !/^[\w-][\w.-]*$/.test(item.name)) {
      throw new Error(`Invalid resource: ${item.kind}/${item.name}`);
    }
    return fileStatus(item, scope, settings);
  } catch (error) {
    return { status: "unknown", error };
  }
}

function runPi(action, scope, source) {
  const flags = scope.label === "Project" ? ["--local", "--approve"] : ["--no-approve"];
  return promisify(execFile)("pi", [action, ...flags, source]);
}

export function removalState(item, scope) {
  const state = installation(item, scope);
  if (state.status !== "registered" || !state.managed) return state;
  const { path, status, locks } = localCheckout(scope, state.registeredSource, { removing: true });
  if (status === "missing checkout") return state;
  return { ...state, path, locks, status: status ?? state.status };
}

export async function uninstall(item, scope) {
  const state = removalState(item, scope);
  const { status, path, error, registeredSource, skillsManaged } = state;
  if (error) throw error;
  if (status === "new") return "unchanged";
  if (status === "registered") {
    if (!state.managed) throw new Error(`Externally managed: local package ${registeredSource} in ${path}`);
    await runPi("remove", scope, registeredSource);
  } else if (status === "current" || (item.kind === "skills" && skillsManaged && (status === "update available" || status === "removed upstream"))) {
    if (item.kind === "skills" && skillsManaged) {
      await skillsRemove(item, scope);
    } else {
      removeFile(item, state);
    }
  } else {
    throw new Error(`Conflict (${status}): refusing to remove ${path}`);
  }
  const after = installation(item, scope);
  if (after.error) throw after.error;
  if (!["new", "different source"].includes(after.status)) {
    throw new Error(`${item.name} still present at ${after.path}`);
  }
  return "uninstalled";
}

export async function install(item, scope) {
  const { status, path, error } = installation(item, scope);
  if (error) throw error;
  switch (status) {
    case "current": return "unchanged";
    case "registered": return "skipped: already registered";
    case "update available": return "skipped: update available";
    case "disabled": throw new Error(`Extensions disabled in ${path}; manage ${item.name} with Pi.`);
    case "pinned": throw new Error(`Version pinned in ${path}; manage ${item.name} with Pi.`);
    case "new": break;
    default: throw new Error(`Conflict (${status}): refusing to overwrite ${path}`);
  }

  if (item.kind === "packages") {
    await runPi("install", scope, item.source);
    if (installation(item, scope).status !== "registered") {
      throw new Error(`Pi did not register ${item.name} in ${path}`);
    }
  } else if (item.kind === "skills") {
    await skillsAdd(item, scope);
    const after = installation(item, scope);
    if (after.status === "update available" && after.skillsManaged && after.path === path) {
      return "installed (installed version differs from catalog; run check again)";
    }
    if (after.status !== "current") {
      throw new Error(`npx skills did not install ${item.name} at ${path}`);
    }
  } else {
    installFile(item, path);
  }
  return "installed";
}
