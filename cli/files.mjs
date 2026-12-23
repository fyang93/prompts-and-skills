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

function receipt(path) {
  return join(dirname(path), `.pibuff-${basename(path)}.json`);
}

function existingStatus(item, path, lock) {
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
  const record = readJson(receipt(path));
  if (record.resource !== `${item.kind}/${item.name}` || !/^[a-f0-9]{64}$/.test(record.hash)) return "unknown";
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
      return { path: target, status: "removed upstream", managed: false };
    }
    const record = readJson(receipt(target));
    if (record.resource !== `${kind}/${name}` || !/^[a-f0-9]{64}$/.test(record.hash)) {
      return { path: target, status: "unknown" };
    }
    const status = fingerprint(target, { includeCaches: true }) === record.hash ? "removed upstream" : "modified";
    return { path: target, status, managed: true };
  }
  for (const path of candidates()) {
    if (!inspect(dirname(path))?.isDirectory() || !inspect(path)) continue;
    const status = existingStatus(item, path, path === target && lock);
    const managed = path === target && !lock && !!inspect(receipt(path))?.isFile();
    return { path, status, managed };
  }
  if (lock) return { path: scope.lock, status: "unknown" };
  return { status: "new", path: target };
}

function verifyFile(item, { path, managed }) {
  // A byte-for-byte match alone doesn't authorize deleting an external copy.
  const record = managed && readJson(receipt(path));
  if (!record || record.resource !== `${item.kind}/${item.name}`) {
    throw new Error(`Externally managed: remove with the original installer (${path})`);
  }
  if (record.hash !== fingerprint(path, { includeCaches: true })) {
    throw new Error(`Refusing to remove modified files or extra assets in ${path}`);
  }
}

export function removeFile(item, state) {
  verifyFile(item, state);
  const { path } = state;
  rmSync(path, { recursive: item.kind === "skills" });
  rmSync(receipt(path));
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

// Stage the full replacement and its receipt before moving the original.
export function updateFile(item, state) {
  const { path } = state;
  const dir = mkdtempSync(join(dirname(path), ".pibuff-update-"));
  const staged = join(dir, "new");
  const backup = join(dir, "old");
  let restore = false;
  try {
    installFile(item, staged);
    // The source may have changed between writing its receipt and copying the bytes.
    if (state.targetHash && (readJson(receipt(staged)).hash !== state.targetHash ||
        fingerprint(staged, { includeCaches: true }) !== state.targetHash)) {
      return false;
    }
    verifyFile(item, state);
    renameSync(path, backup);
    restore = true;
    renameSync(staged, path);
    try {
      renameSync(receipt(staged), receipt(path));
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

export function installFile(item, target) {
  const { source, name, kind } = item;
  const stat = inspect(source);
  if (!(kind === "skills" ? stat?.isDirectory() : stat?.isFile())) throw new Error(`Invalid ${kind} source: ${source}`);
  const path = receipt(target);
  const record = { resource: `${kind}/${name}`, hash: fingerprint(source) };
  if (inspect(path) && readJson(path).resource !== record.resource) throw new Error(`Conflict: ${path}`);
  mkdirSync(dirname(target), { recursive: true });
  const temporary = path + "." + randomUUID();
  writeFileSync(temporary, JSON.stringify(record) + "\n", { flag: "wx" });
  try {
    copyNew(source, target);
    try {
      renameSync(temporary, path);
    } catch (error) {
      rmSync(target, { recursive: true, force: true });
      throw error;
    }
  } finally {
    rmSync(temporary, { force: true });
  }
}
