import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspect } from "./files.mjs";
import { git, gitAsync } from "./git.mjs";
import { gitRepository } from "./packages.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

function frontmatterDescription(file) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(file, "utf8"));
  const line = match?.[1].match(/^description:\s*(.+)$/m)?.[1].trim();
  return line ? line.replace(/^(["'])(.*)\1$/, "$2").trim() : undefined;
}

function readEntries(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

export function discoverResources(base) {
  const items = [];
  const repoUrl = readRepositoryUrl(base);
  const skillsDir = resolve(base, "skills");
  for (const entry of readEntries(skillsDir)) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const skillDir = join(skillsDir, entry.name);
    const skillFile = join(skillDir, "SKILL.md");
    try {
      const description = frontmatterDescription(skillFile) || entry.name;
      items.push({ kind: "skills", name: entry.name, source: skillDir, description, ...(repoUrl ? { repoUrl } : {}) });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  function visitPrompts(dir) {
    for (const entry of readEntries(dir)) {
      if (entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        visitPrompts(full);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        const name = basename(entry.name, ".md");
        items.push({ kind: "prompts", name, source: full, description: frontmatterDescription(full) || name });
      }
    }
  }
  visitPrompts(resolve(base, "prompts"));

  const modulesFile = resolve(base, ".gitmodules");
  const modules = inspect(modulesFile) ? readFileSync(modulesFile, "utf8") : "";
  for (const section of modules.split(/^\s*\[/m)) {
    if (!/^submodule\s+"/i.test(section)) continue;
    const fields = Object.fromEntries(Array.from(
      section.matchAll(/^\s*(path|url|description)\s*=\s*(.+)$/gim),
      ([, key, value]) => [key.toLowerCase(), value.trim().replace(/^"(.*)"$/, "$1")],
    ));
    const name = /^packages\/([\w-][\w.-]*)$/.exec(fields.path)?.[1];
    if (!name) continue;
    const repo = gitRepository(fields.url);
    if (!repo || repo.ref) throw new Error(`Invalid submodule URL for ${fields.path}`);
    items.push({ kind: "packages", name, source: "git:" + repo.path, description: fields.description || repo.path });
  }

  const kindOrder = ["skills", "prompts", "packages"];
  return items.sort((a, b) => kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind) || a.name.localeCompare(b.name, "en"));
}

function readRepositoryUrl(base = root) {
  try {
    const pkg = JSON.parse(readFileSync(join(base, "package.json"), "utf8"));
    const raw = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
    if (typeof raw !== "string" || !raw.trim()) return;
    const repo = gitRepository(raw.trim());
    if (repo && !repo.ref) return `https://${repo.path}.git`;
    if (raw.trim().startsWith("file://")) return raw.trim();
  } catch {
    return;
  }
}

function defaultCacheDir(url) {
  const base = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  const key = createHash("sha256").update(url).digest("hex").slice(0, 16);
  return join(base, "pibuff", "catalog", key);
}

function cachedHead(url, target) {
  if (!inspect(target)) return;
  // Never reset or clean a parent repository, a foreign checkout, or a dirty cache.
  if (!inspect(join(target, ".git"))?.isDirectory() ||
      realpathSync(git(target, "rev-parse", "--show-toplevel")) !== realpathSync(target) ||
      git(target, "config", "--local", "--get-all", "remote.origin.url") !== url ||
      git(target, "status", "--porcelain", "--ignored", "--untracked-files=normal")) {
    throw new Error("Unrecognized or modified catalog cache");
  }
  return git(target, "rev-parse", "--verify", "HEAD");
}

async function refreshClone(url, target, head) {
  if (head) {
    try {
      const [tip] = (await gitAsync(target, ["ls-remote", url, "HEAD"])).trim().split(/\s+/);
      if (tip && /^[a-f0-9]{40,64}$/.test(tip) && tip === head) return;
    } catch {
      // A failed tip lookup does not rule out a successful fetch.
    }
    await gitAsync(target, ["fetch", "--depth", "1", "--no-tags", "--no-recurse-submodules", url, "HEAD"]);
    await gitAsync(target, ["checkout", "--detach", "--quiet", "--no-overwrite-ignore", "FETCH_HEAD"]);
    return;
  }
  // Fail before creating a cache directory if Git is missing.
  git(root, "--version");
  const parent = dirname(target);
  mkdirSync(parent, { recursive: true });
  const stage = mkdtempSync(join(parent, ".pibuff-catalog-"));
  try {
    git(parent, "clone", "--quiet", "--depth", "1", "--single-branch", "--no-tags", "--no-recurse-submodules", url, stage);
    // Git can report a successful clone without checking out a commit.
    git(stage, "rev-parse", "--verify", "HEAD");
    renameSync(stage, target);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export async function loadCatalog({ url = readRepositoryUrl(), cacheDir, onCached } = {}) {
  if (!url) throw new Error("Missing or invalid catalog repository in package.json.");
  const target = cacheDir ?? defaultCacheDir(url);
  let warning;
  try {
    const head = cachedHead(url, target);
    if (head && onCached) {
      // A stale catalog or selector must never prevent the authoritative refresh.
      try { onCached(discoverResources(target)); } catch {}
    }
    try {
      await refreshClone(url, target, head);
    } catch (error) {
      if (!head || !cachedHead(url, target)) throw error;
      warning = `could not refresh upstream catalog (${gitReason(error)}); using cached catalog.`;
    }
    return { dir: target, source: warning ? "cache" : "upstream", warning, resources: discoverResources(target) };
  } catch (error) {
    throw new Error(`Cannot load upstream catalog; no usable cache: ${gitReason(error)}`, { cause: error });
  }
}

function gitReason(error) {
  return (error.stderr || error.message).trim().split("\n")[0];
}
