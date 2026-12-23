import { createHash, randomUUID } from "node:crypto";
import {
  constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync,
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

const repositories = new Set(["norepfy/pi-buff", "norepfy/pi-kit", "norepfy/agent-kit", "fyang93/agent-kit", "fyang93/my-skills"]);

const lockFileName = ".pi-buff-lock.json";

function resourceKey(item) {
  return `${item.kind}/${item.name}`;
}

function lockPath(scope) {
  return join(scope.dir, lockFileName);
}

function readLock(scope) {
  if (!scope?.dir) return {};
  const path = lockPath(scope);
  if (!inspect(scope.dir)?.isDirectory() || !inspect(path)) return {};
  const data = readJson(path);
  const resources = data.resources;
  if (!resources || typeof resources !== "object" || Array.isArray(resources)) return {};
  return resources;
}

function writeLock(scope, resources) {
  const path = lockPath(scope);
  const entries = Object.entries(resources).sort(([a], [b]) => a.localeCompare(b, "en"));
  if (!entries.length) {
    if (inspect(path)) rmSync(path, { force: true });
    return;
  }
  mkdirSync(scope.dir, { recursive: true });
  const temp = path + "." + randomUUID();
  const payload = { version: 1, resources: Object.fromEntries(entries) };
  try {
    writeFileSync(temp, JSON.stringify(payload, null, 2) + "\n", { flag: "wx" });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

function receipt(path) {
  return join(dirname(path), `.pibuff-${basename(path)}.json`);
}

function readRecord(item, path, scope) {
  const key = resourceKey(item);
  const entry = readLock(scope)[key];
  if (entry && typeof entry === "object" && !Array.isArray(entry) && /^[a-f0-9]{64}$/.test(entry.hash)) {
    return { resource: key, hash: entry.hash, source: "lock" };
  }
  const legacy = readJson(receipt(path));
  if (legacy.resource === key && /^[a-f0-9]{64}$/.test(legacy.hash)) {
    return { resource: key, hash: legacy.hash, source: "legacy" };
  }
  return {};
}

function existingStatus(item, path, lock, scope) {
  const skill = item.kind === "skills";
  if (lock && (!repositories.has(lock.source) ||
      (lock.skillPath && lock.skillPath !== `skills/${item.name}/SKILL.md`))) return "different source";
  const stat = inspect(path);
  if (skill ? !stat.isDirectory() || !inspect(join(path, "SKILL.md"))?.isFile() : !stat.isFile()) return "unknown";
  const installed = fingerprint(path);
  if (installed === fingerprint(item.source)) return "current";

  // A difference alone says nothing about which side changed.
  if (lock) {
    const hash = lock.computedHash ?? lock.skillFolderHash;
    if (lock.computedHashScope || !/^[a-f0-9]{64}$/.test(hash)) return "unknown";
    if (hash !== fingerprint(path, { skillsLock: true })) return "modified";
    return hash === fingerprint(item.source, { skillsLock: true }) ? "unknown" : "update available";
  }
  const record = readRecord(item, path, scope);
  if (record.resource !== resourceKey(item) || !/^[a-f0-9]{64}$/.test(record.hash)) return "unknown";
  return installed === record.hash && fingerprint(path, { includeCaches: true }) === record.hash
    ? "update available" : "modified";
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
      const hash = lock.computedHash ?? lock.skillFolderHash;
      if (lock.computedHashScope || !/^[a-f0-9]{64}$/.test(hash)) {
        return { path: target, status: "unknown", managed: false };
      }
      const status = fingerprint(target, { skillsLock: true }) === hash ? "removed upstream" : "modified";
      return { path: target, status, managed: true, skillsManaged: true };
    }
    const record = readRecord(item, target, scope);
    if (record.resource !== resourceKey(item) || !/^[a-f0-9]{64}$/.test(record.hash)) {
      return { path: target, status: "unknown" };
    }
    const status = fingerprint(target, { includeCaches: true }) === record.hash ? "removed upstream" : "modified";
    return { path: target, status, managed: true };
  }
  for (const path of candidates()) {
    if (!inspect(dirname(path))?.isDirectory() || !inspect(path)) continue;
    const isTargetLock = path === target && lock;
    const status = existingStatus(item, path, isTargetLock, scope);
    const hasRecord = Object.hasOwn(readLock(scope), resourceKey(item)) || !!inspect(receipt(path))?.isFile();
    const skillsManaged = !!(isTargetLock && repositories.has(lock.source) &&
      (!lock.skillPath || lock.skillPath === `skills/${name}/SKILL.md`));
    const managed = path === target && (skillsManaged || (!lock && hasRecord));
    return { path, status, managed, ...(skillsManaged ? { skillsManaged: true } : {}) };
  }
  if (lock) return { path: scope.lock, status: "unknown" };
  return { status: "new", path: target };
}

function verifyFile(item, { path, managed }, scope) {
  // A byte-for-byte match alone doesn't authorize deleting an external copy.
  const record = managed && readRecord(item, path, scope);
  if (!record || record.resource !== resourceKey(item)) {
    throw new Error(`Externally managed: remove with the original installer (${path})`);
  }
  if (record.hash !== fingerprint(path, { includeCaches: true })) {
    throw new Error(`Refusing to remove modified files or extra assets in ${path}`);
  }
}

export function removeFile(item, state, scope) {
  verifyFile(item, state, scope);
  const { path } = state;
  rmSync(path, { recursive: item.kind === "skills" });
  const key = resourceKey(item);
  if (scope) {
    const resources = readLock(scope);
    if (Object.hasOwn(resources, key)) {
      delete resources[key];
      writeLock(scope, resources);
    }
  }
  if (inspect(receipt(path))?.isFile()) rmSync(receipt(path), { force: true });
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
  const scanReceipts = (dir, kind, pattern) => {
    try {
      if (!inspect(dir)?.isDirectory()) return;
      for (const name of readdirSync(dir)) {
        const match = pattern.exec(name);
        if (!match) continue;
        let record;
        try { record = readJson(join(dir, name)); }
        catch { continue; } // A damaged receipt must not hide unrelated installations.
        if (record.resource === `${kind}/${match[1]}` && /^[a-f0-9]{64}$/.test(record.hash)) {
          add(kind, match[1]);
        }
      }
    } catch {
      // Unreadable or unsafe directory is surfaced when checking/installing individual items.
    }
  };
  try {
    for (const [key, entry] of Object.entries(readLock(scope))) {
      const match = /^(skills|prompts)\/([\w-][\w.-]*)$/.exec(key);
      if (match && entry && typeof entry === "object" && /^[a-f0-9]{64}$/.test(entry.hash)) {
        add(match[1], match[2]);
      }
    }
  } catch {
    // Ignore here; individual checks report unsafe or damaged lockfiles.
  }
  try {
    if (inspect(scope.dir)?.isDirectory()) {
      scanReceipts(join(scope.dir, "prompts"), "prompts", /^\.pibuff-([\w-][\w.-]*)\.md\.json$/);
    }
  } catch {
    // Ignore here; individual checks report unsafe scope paths.
  }
  if (scope.agents) {
    try {
      if (inspect(scope.agents)?.isDirectory()) {
        scanReceipts(join(scope.agents, "skills"), "skills", /^\.pibuff-([\w-][\w.-]*)\.json$/);
      }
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

// Stage the full replacement before moving the original and updating the lockfile.
export function updateFile(item, state, scope) {
  const { path } = state;
  const dir = mkdtempSync(join(dirname(path), ".pibuff-update-"));
  const staged = join(dir, "new");
  const backup = join(dir, "old");
  let restore = false;
  try {
    const stat = inspect(item.source);
    if (!(item.kind === "skills" ? stat?.isDirectory() : stat?.isFile())) {
      throw new Error(`Invalid ${item.kind} source: ${item.source}`);
    }
    const hash = fingerprint(item.source);
    copyNew(item.source, staged);
    // The source may have changed between reading its hash and copying the bytes.
    if (state.targetHash && (hash !== state.targetHash ||
        fingerprint(staged, { includeCaches: true }) !== state.targetHash)) {
      return false;
    }
    verifyFile(item, state, scope);
    renameSync(path, backup);
    restore = true;
    renameSync(staged, path);
    try {
      const key = resourceKey(item);
      if (scope) {
        writeLock(scope, { ...readLock(scope), [key]: { hash } });
        if (inspect(receipt(path))?.isFile()) rmSync(receipt(path), { force: true });
      } else {
        const legacy = receipt(path);
        const temp = legacy + "." + randomUUID();
        writeFileSync(temp, JSON.stringify({ resource: key, hash }) + "\n", { flag: "wx" });
        try {
          renameSync(temp, legacy);
        } finally {
          rmSync(temp, { force: true });
        }
      }
    } catch (error) {
      renameSync(path, staged);
      throw error;
    }
    restore = false;
    return true;
  } finally {
    if (restore) renameSync(backup, path);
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

export function installFile(item, target, scope) {
  const { source, kind } = item;
  const stat = inspect(source);
  if (!(kind === "skills" ? stat?.isDirectory() : stat?.isFile())) throw new Error(`Invalid ${kind} source: ${source}`);
  const hash = fingerprint(source);
  const key = resourceKey(item);
  const legacy = receipt(target);
  if (inspect(legacy) && readJson(legacy).resource !== key) throw new Error(`Conflict: ${legacy}`);
  const existing = scope ? readLock(scope) : null;
  mkdirSync(dirname(target), { recursive: true });
  copyNew(source, target);
  try {
    if (scope) {
      writeLock(scope, { ...existing, [key]: { hash } });
      if (inspect(legacy)?.isFile()) rmSync(legacy, { force: true });
    } else {
      const temporary = legacy + "." + randomUUID();
      writeFileSync(temporary, JSON.stringify({ resource: key, hash }) + "\n", { flag: "wx" });
      try {
        renameSync(temporary, legacy);
      } finally {
        rmSync(temporary, { force: true });
      }
    }
  } catch (error) {
    rmSync(target, { recursive: true, force: true });
    throw error;
  }
}
