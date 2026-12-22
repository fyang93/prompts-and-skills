import { createHash, randomUUID } from "node:crypto";
import {
  constants, copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync,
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
function fingerprint(root, { skillsLock = false, includeCaches = false } = {}) {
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
  return installed === record.hash ? "update available" : "modified";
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
  for (const path of candidates()) {
    if (!inspect(dirname(path))?.isDirectory() || !inspect(path)) continue;
    const status = existingStatus(item, path, path === target && lock);
    const managed = path === target && !lock && !!inspect(receipt(path))?.isFile();
    return { path, status, managed };
  }
  if (lock) return { path: scope.lock, status: "unknown" };
  return { status: "new", path: target };
}

export function removeFile(item, { path, managed }) {
  // A byte-for-byte match alone doesn't authorize deleting an external copy.
  const record = managed && readJson(receipt(path));
  if (!record || record.resource !== `${item.kind}/${item.name}`) {
    throw new Error(`Externally managed: remove with the original installer (${path})`);
  }
  if (record.hash !== fingerprint(path, { includeCaches: true })) {
    throw new Error(`Refusing to remove modified files or extra assets in ${path}`);
  }
  rmSync(path, { recursive: item.kind === "skills" });
  rmSync(receipt(path));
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
