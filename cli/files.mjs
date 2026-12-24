import { createHash } from "node:crypto";
import {
  constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export function inspect(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) throw new Error(`Refusing to follow symlink: ${path}`);
  return stat;
}

export function readJson(path) {
  // Settings and skill locks are read-only inputs, often managed by dotfile tools.
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat) return {};
  if (!stat.isFile()) throw new Error(`Expected a JSON file: ${path}`);
  try {
    const data = JSON.parse(readFileSync(path, "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Expected an object");
    return data;
  } catch (error) {
    throw new Error(`Cannot read ${path}: ${error.message}`);
  }
}

export function fingerprint(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

const repositories = new Set(["norepfy/pi-buff", "norepfy/pi-kit", "norepfy/agent-kit", "fyang93/agent-kit", "fyang93/my-skills"]);

// A skill owns its entire subtree. Only configured prompt directories
// recurse; the default .pi/prompts directory stays flat.
function findResource(dir, file, skill) {
  if (skill) {
    if (inspect(join(dir, "SKILL.md"))?.isFile()) return basename(dir) === file ? dir : undefined;
  } else {
    const path = join(dir, file);
    if (inspect(path)?.isFile()) return path;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const match = findResource(join(dir, entry.name), file, skill);
    if (match) return match;
  }
}

export function fileStatus(item, scope, settings) {
  const { name, kind } = item;
  const skill = kind === "skills";
  const file = skill ? name : name + ".md";
  const base = skill ? scope.agents : scope.dir;
  if (!base) throw new Error("Project skills in your home directory would be global. Select Global or change directory.");
  inspect(base);
  const target = join(base, kind, file);
  const configured = settings[kind] ?? [];
  if (!Array.isArray(configured)) throw new Error(`Invalid ${kind} setting`);
  function* candidates() {
    yield target;
    const roots = new Set();
    if (skill) {
      yield join(scope.dir, kind, file);
      roots.add(join(base, kind));
      roots.add(join(scope.dir, kind));
    }
    for (const entry of configured) {
      if (typeof entry !== "string" || entry.startsWith("-") || entry.startsWith("!")) continue;
      let path = resolve(scope.dir, entry.replace(/^\+/, "").replace(/^~(?=\/|$)/, scope.home));
      if (skill && basename(path) === "SKILL.md") path = dirname(path);
      roots.add(path);
    }
    for (const root of roots) {
      if (inspect(root)?.isDirectory()) {
        const match = findResource(root, file, skill);
        if (match) yield match;
      } else if (!skill && basename(root) === file) yield root;
    }
  }
  const lock = skill ? readJson(scope.lock).skills?.[name] : null;
  for (const path of candidates()) {
    if (!inspect(dirname(path))?.isDirectory()) continue;
    const stat = inspect(path);
    if (!stat) continue;
    const targetCopy = path === target;
    if (skill) {
      if (!stat.isDirectory() || !inspect(join(path, "SKILL.md"))?.isFile()) return { path, status: "unknown" };
      // The lock identifies the owner only. Versions and edits belong to skills.
      if (targetCopy && lock && (!repositories.has(lock.source) ||
          (lock.skillPath && lock.skillPath !== `skills/${name}/SKILL.md`))) {
        return { path, status: "different source" };
      }
      return { path, status: item.removed ? "removed upstream" : "installed", managed: targetCopy && !!lock };
    }
    if (!stat.isFile()) return { path, status: "unknown" };
    const status = fingerprint(path) === fingerprint(item.source) ? "current" : targetCopy ? "update available" : "unknown";
    return { path, status, managed: targetCopy };
  }
  if (lock) return { path: scope.lock, status: "unknown" };
  return { status: "new", path: target };
}

function verifyFile(item, { path, managed }) {
  if (item.kind !== "prompts" || !managed) {
    throw new Error(`Externally managed: remove with the original installer (${path})`);
  }
  const stat = inspect(path);
  if (!stat?.isFile()) throw new Error(`Expected a regular file: ${path}`);
}

export function removeFile(item, state) {
  verifyFile(item, state);
  rmSync(state.path);
}

export function removedResources(catalog, scope) {
  if (!scope.agents) return [];
  const known = new Set(catalog.filter(item => item.kind === "skills").map(item => item.name));
  let skills;
  try { skills = readJson(scope.lock).skills; }
  catch { return []; } // Individual resources report unreadable locks.
  return Object.entries(skills ?? {})
    .filter(([name, entry]) => !known.has(name) && /^[\w-][\w.-]*$/.test(name) && repositories.has(entry?.source))
    .map(([name]) => ({ kind: "skills", name, source: "", description: "Removed upstream", removed: true }))
    .sort((a, b) => a.name.localeCompare(b.name, "en"));
}

export function installFile(item, target) {
  if (item.kind !== "prompts" || !inspect(item.source)?.isFile()) throw new Error(`Invalid prompt source: ${item.source}`);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(item.source, target, constants.COPYFILE_EXCL);
}

export function updateFile(item, state) {
  const { path, targetHash } = state;
  const dir = mkdtempSync(join(dirname(path), ".pibuff-update-"));
  try {
    const staged = join(dir, "new");
    installFile(item, staged);
    // The user selected overwrite. Only the upstream snapshot needs to match.
    if (fingerprint(staged) !== targetHash) return false;
    verifyFile(item, state);
    renameSync(staged, path);
    return true;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
