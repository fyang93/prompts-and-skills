import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

function hashDir(root) {
  const files = [];
  function visit(dir, prefix) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "__pycache__" || entry.name.endsWith(".pyc")) continue;
      const full = join(dir, entry.name);
      const key = prefix ? prefix + "/" + entry.name : entry.name;
      if (entry.isDirectory()) visit(full, key);
      else if (entry.isFile()) files.push({ key, path: full });
    }
  }
  visit(root, "");
  const hash = createHash("sha256");
  for (const { key, path } of files.sort((a, b) => Buffer.compare(Buffer.from(a.key), Buffer.from(b.key)))) {
    const data = readFileSync(path);
    hash.update(key).update("\0" + data.length + "\0").update(data);
  }
  return hash.digest("hex");
}

function writeLock(lockFile, updater) {
  let data = { version: 2, skills: {} };
  try { data = JSON.parse(readFileSync(lockFile, "utf8")); } catch {}
  if (!data.skills) data.skills = {};
  updater(data.skills);
  mkdirSync(dirname(lockFile), { recursive: true });
  writeFileSync(lockFile, JSON.stringify(data, null, 2) + "\n");
}

export function installFakeNpx(binDir, { sourceRoot, logFile } = {}) {
  mkdirSync(binDir, { recursive: true });
  const script = join(binDir, "npx");
  const code = `#!${process.execPath}
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

const args = process.argv.slice(2);
if (process.env.FAKE_NPX_LOG) {
  mkdirSync(dirname(process.env.FAKE_NPX_LOG), { recursive: true });
  const prev = existsSync(process.env.FAKE_NPX_LOG) ? readFileSync(process.env.FAKE_NPX_LOG, "utf8") : "";
  writeFileSync(process.env.FAKE_NPX_LOG, prev + JSON.stringify(args) + "\\n");
}

const i = args.indexOf("skills");
if (i < 0) process.exit(1);
const cmd = args[i + 1];
const global = args.includes("-g") || args.includes("--global");
const base = global ? (process.env.HOME || homedir()) : process.cwd();
const lockFile = global
  ? join(process.env.XDG_STATE_HOME ? join(process.env.XDG_STATE_HOME, "skills") : join(base, ".agents"), ".skill-lock.json")
  : join(base, "skills-lock.json");

function hashDir(root) {
  const files = [];
  function visit(dir, prefix) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "__pycache__" || entry.name.endsWith(".pyc")) continue;
      const full = join(dir, entry.name);
      const key = prefix ? prefix + "/" + entry.name : entry.name;
      if (entry.isDirectory()) visit(full, key);
      else if (entry.isFile()) files.push({ key, path: full });
    }
  }
  visit(root, "");
  const hash = createHash("sha256");
  for (const { key, path } of files.sort((a, b) => Buffer.compare(Buffer.from(a.key), Buffer.from(b.key)))) {
    const data = readFileSync(path);
    hash.update(key).update("\\0" + data.length + "\\0").update(data);
  }
  return hash.digest("hex");
}

function readLock() {
  try { return JSON.parse(readFileSync(lockFile, "utf8")); }
  catch { return { version: 2, skills: {} }; }
}

function writeLock(data) {
  mkdirSync(dirname(lockFile), { recursive: true });
  writeFileSync(lockFile, JSON.stringify(data, null, 2) + "\\n");
}

const sourceRoot = process.env.FAKE_NPX_SOURCE || ${JSON.stringify(sourceRoot ?? "")};

if (cmd === "add" || cmd === "update" || cmd === "check") {
  const skillIdx = args.indexOf("--skill");
  const name = skillIdx >= 0 ? args[skillIdx + 1] : args[i + 2];
  const src = join(sourceRoot, "skills", name);
  if (!existsSync(src)) { console.error("missing skill: " + name); process.exit(1); }
  const dst = join(base, ".agents/skills", name);
  const data = readLock();
  const result = status => console.log(JSON.stringify([{ name, scope: global ? "global" : "project", status }]));
  if (cmd === "check" || (cmd === "update" && hashDir(src) === data.skills[name].computedHash)) {
    const outdated = hashDir(src) !== data.skills[name].computedHash;
    result(outdated ? "outdated" : "up_to_date");
    process.exit(outdated ? 1 : 0);
  }
  rmSync(dst, { recursive: true, force: true });
  mkdirSync(dirname(dst), { recursive: true });
  cpSync(src, dst, { recursive: true, filter: p => !p.endsWith("__pycache__") && !p.endsWith(".pyc") });
  data.skills[name] = {
    ref: data.skills[name]?.ref,
    source: "norepfy/pi-buff",
    skillPath: "skills/" + name + "/SKILL.md",
    computedHash: hashDir(dst),
  };
  writeLock(data);
  if (args.includes("--json")) result(cmd === "add" ? "installed" : "updated");
} else if (cmd === "remove") {
  const name = args[i + 2];
  rmSync(join(base, ".agents/skills", name), { recursive: true, force: true });
  const data = readLock();
  delete data.skills[name];
  writeLock(data);
} else {
  process.exit(1);
}
`;
  writeFileSync(script, code, { mode: 0o755 });
  return { script, hashDir, writeLock, logFile };
}
