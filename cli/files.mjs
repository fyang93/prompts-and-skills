import { createHash } from "node:crypto";
import {
  constants, copyFileSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export function inspect(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) throw new Error(`Refusing to follow symlink: ${path}`);
  return stat;
}

export function readJson(path) {
  const stat = inspect(path);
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

function assets(dir) {
  return readdirSync(dir).filter(name => name !== "__pycache__" && !name.endsWith(".pyc"));
}

// Compare complete trees, including executable bits. For an external skills lock
// compute its content-only SHA-256 instead, with normalized paths and CRLF.
export function fingerprint(root, { skillsLock = false, includeCaches = false } = {}) {
  const files = [];
  function visit(path, key) {
    const stat = inspect(path);
    if (stat?.isDirectory()) {
      for (const name of includeCaches ? readdirSync(path) : assets(path)) {
        if (skillsLock && [".git", "__pypackages__", "metadata.json"].includes(name)) continue;
        visit(join(path, name), key ? key + "/" + name : name);
      }
    } else if (stat?.isFile()) {
      files.push({ key: Buffer.from(key), path, mode: stat.mode & 0o111 });
    } else throw new Error(`Unsupported asset: ${path}`);
  }
  visit(root, "");
  const hash = createHash("sha256");
  for (const { key, path, mode } of files.sort((a, b) => Buffer.compare(a.key, b.key))) {
    let data = readFileSync(path);
    if (!skillsLock) hash.update(mode + "\0");
    else if (!data.includes(0) && data.includes("\r\n")) {
      data = Buffer.from(data.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
    }
    hash.update(key).update("\0" + data.length + "\0").update(data);
  }
  return hash.digest("hex");
}

function gitTreeHash(root) {
  const stat = inspect(root);
  if (stat?.isFile()) {
    const data = readFileSync(root);
    return createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex");
  }
  if (!stat?.isDirectory()) throw new Error(`Unsupported asset: ${root}`);
  const entries = [];
  for (const name of assets(root)) {
    const path = join(root, name);
    const child = inspect(path);
    if (child?.isDirectory()) {
      const hash = gitTreeHash(path);
      if (hash) entries.push({ mode: "40000", name, hash, sort: name + "/" });
    } else if (child?.isFile()) {
      entries.push({ mode: child.mode & 0o100 ? "100755" : "100644", name, hash: gitTreeHash(path), sort: name });
    } else {
      throw new Error(`Unsupported asset: ${path}`);
    }
  }
  if (!entries.length) return null;
  entries.sort((a, b) => Buffer.compare(Buffer.from(a.sort), Buffer.from(b.sort)));
  const body = Buffer.concat(entries.map(e => Buffer.concat([
    Buffer.from(`${e.mode} ${e.name}\0`), Buffer.from(e.hash, "hex"),
  ])));
  return createHash("sha1").update(`tree ${body.length}\0`).update(body).digest("hex");
}

function matchSkillLockHash(path, lock) {
  if (lock.computedHashScope) return null;
  if (typeof lock.computedHash === "string" && /^[a-f0-9]{64}$/.test(lock.computedHash)) {
    return { hash: lock.computedHash, kind: "sha256", match: lock.computedHash === fingerprint(path, { skillsLock: true }) };
  }
  if (typeof lock.skillFolderHash === "string" && /^[a-f0-9]{40}$/.test(lock.skillFolderHash)) {
    return { hash: lock.skillFolderHash, kind: "tree", match: lock.skillFolderHash === gitTreeHash(path) };
  }
  if (typeof lock.skillFolderHash === "string" && /^[a-f0-9]{64}$/.test(lock.skillFolderHash)) {
    return { hash: lock.skillFolderHash, kind: "sha256", match: lock.skillFolderHash === fingerprint(path, { skillsLock: true }) };
  }
  return null;
}

const repositories = new Set(["norepfy/pi-buff", "norepfy/pi-kit", "norepfy/agent-kit", "fyang93/agent-kit", "fyang93/my-skills"]);

function existingStatus(item, path, lock, isTarget) {
  const skill = item.kind === "skills";
  if (lock && (!repositories.has(lock.source) ||
      (lock.skillPath && lock.skillPath !== `skills/${item.name}/SKILL.md`))) return "different source";
  const stat = inspect(path);
  if (skill ? !stat.isDirectory() || !inspect(join(path, "SKILL.md"))?.isFile() : !stat.isFile()) return "unknown";
  const installed = fingerprint(path);
  if (installed === fingerprint(item.source)) return "current";

  if (lock) {
    const check = matchSkillLockHash(path, lock);
    if (!check) return "unknown";
    if (!check.match) return "modified";
    const sourceHash = check.kind === "tree" ? gitTreeHash(item.source) : fingerprint(item.source, { skillsLock: true });
    return check.hash === sourceHash ? "unknown" : "update available";
  }
  // Prompts installed directly in the scope's prompts dir have no lockfile;
  // differing copies are unchecked by default in interactive update and skipped by bulk update -y.
  if (!skill && isTarget) return "update available";
  return "unknown";
}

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
  if (item.removed) {
    if (!inspect(dirname(target))?.isDirectory() || !inspect(target)) {
      return lock ? { path: scope.lock, status: "unknown" } : { path: target, status: "new" };
    }
    const stat = inspect(target);
    if (skill ? !stat.isDirectory() || !inspect(join(target, "SKILL.md"))?.isFile() : !stat.isFile()) {
      return { path: target, status: "unknown" };
    }
    if (lock) {
      if (!repositories.has(lock.source) ||
          (lock.skillPath && lock.skillPath !== `skills/${name}/SKILL.md`)) {
        return { path: target, status: "different source", managed: false };
      }
      const check = matchSkillLockHash(target, lock);
      if (!check) {
        return { path: target, status: "unknown", managed: false };
      }
      const status = check.match ? "removed upstream" : "modified";
      return { path: target, status, managed: true, skillsManaged: true, ref: lock.ref };
    }
    return { path: target, status: "unknown" };
  }
  for (const path of candidates()) {
    if (!inspect(dirname(path))?.isDirectory() || !inspect(path)) continue;
    const isTarget = path === target;
    const isTargetLock = isTarget && lock;
    const status = existingStatus(item, path, isTargetLock, isTarget);
    const skillsManaged = !!(isTargetLock && repositories.has(lock.source) &&
      (!lock.skillPath || lock.skillPath === `skills/${name}/SKILL.md`));
    const managed = isTarget && (skillsManaged || !skill);
    return { path, status, managed, ...(skillsManaged ? { skillsManaged: true, ref: lock.ref } : {}) };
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
  const known = new Set(catalog.map(item => `${item.kind}/${item.name}`));
  const found = [];
  const seen = new Set();
  const add = (kind, name) => {
    const key = `${kind}/${name}`;
    if (known.has(key) || seen.has(key)) return;
    seen.add(key);
    found.push({ kind, name, source: "", description: "Removed upstream", removed: true });
  };
  if (scope.agents) {
    try {
      const lockSkills = readJson(scope.lock).skills;
      if (lockSkills && typeof lockSkills === "object" && !Array.isArray(lockSkills)) {
        for (const [name, entry] of Object.entries(lockSkills)) {
          if (/^[\w-][\w.-]*$/.test(name) && entry && repositories.has(entry.source)) {
            add("skills", name);
          }
        }
      }
    } catch {
      // Ignore here; individual checks report unsafe scope paths.
    }
  }
  const kindOrder = ["skills", "prompts", "packages"];
  return found.sort((a, b) => kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind) || a.name.localeCompare(b.name, "en"));
}

// Stage the full replacement before moving the original.
export function updateFile(item, state) {
  const { path } = state;
  const dir = mkdtempSync(join(dirname(path), ".pibuff-update-"));
  const staged = join(dir, "new");
  const backup = join(dir, "old");
  let restore = false;
  try {
    const stat = inspect(item.source);
    if (item.kind !== "prompts" || !stat?.isFile()) throw new Error(`Invalid prompt source: ${item.source}`);
    const hash = fingerprint(item.source);
    copyNew(item.source, staged);
    // The source may have changed between reading its hash and copying the bytes.
    if (state.targetHash && (hash !== state.targetHash ||
        fingerprint(staged, { includeCaches: true }) !== state.targetHash)) {
      return false;
    }
    // Both publish and rollback require exclusive links. Fail before moving
    // the original on filesystems that do not support them.
    linkSync(staged, join(dir, "probe"));
    verifyFile(item, state);
    renameSync(path, backup);
    restore = true;
    // Check the actual file we moved, not an earlier observation of the path.
    if (fingerprint(backup) !== state.installedHash) return false;
    linkSync(staged, path); // Never overwrite an edit created during the swap.
    restore = false;
    return true;
  } finally {
    if (restore) {
      try { linkSync(backup, path); }
      catch (cause) {
        throw new Error(`Cannot restore ${path} without risking a conflict; original retained at ${backup}`, { cause });
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

function copyNew(source, target) {
  const stat = inspect(source);
  if (stat.isFile()) return copyFileSync(source, target, constants.COPYFILE_EXCL);
  if (!stat.isDirectory()) throw new Error(`Unsupported asset: ${source}`);
  mkdirSync(target);
  try {
    for (const name of assets(source)) copyNew(join(source, name), join(target, name));
  } catch (error) {
    rmSync(target, { recursive: true, force: true });
    throw error;
  }
}

export function installFile(item, target) {
  const { source, kind } = item;
  const stat = inspect(source);
  if (!(kind === "skills" ? stat?.isDirectory() : stat?.isFile())) throw new Error(`Invalid ${kind} source: ${source}`);
  mkdirSync(dirname(target), { recursive: true });
  copyNew(source, target);
}
