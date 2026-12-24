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

export function discoverResources(base = root) {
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

  // Ship the kit's .gitmodules: no checkout or Git executable needed to browse.
  const modules = readFileSync(resolve(base, ".gitmodules"), "utf8");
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

export const resources = discoverResources();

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

function cachedClone(url, target) {
  if (!inspect(target)) return false;
  // Never reset or clean a parent repository, a foreign checkout, or a dirty cache.
  if (!inspect(join(target, ".git"))?.isDirectory() ||
      realpathSync(git(target, "rev-parse", "--show-toplevel")) !== realpathSync(target) ||
      git(target, "config", "--local", "--get-all", "remote.origin.url") !== url ||
      git(target, "status", "--porcelain", "--ignored", "--untracked-files=normal")) {
    throw new Error("Unrecognized or modified catalog cache");
  }
  return true;
}

async function refreshClone(url, target, cached) {
  if (cached) {
    try {
      const head = git(target, "rev-parse", "--verify", "HEAD");
      const [tip] = (await gitAsync(target, ["ls-remote", url, "HEAD"])).trim().split(/\s+/);
      if (tip && /^[a-f0-9]{40,64}$/.test(tip) && tip === head) return;
    } catch {
      // Fall through to fetch so offline/error behavior matches existing fallback.
    }
    await gitAsync(target, ["fetch", "--depth", "1", "--no-tags", "--no-recurse-submodules", url, "HEAD"]);
    await gitAsync(target, ["checkout", "--detach", "--quiet", "--no-overwrite-ignore", "FETCH_HEAD"]);
    return;
  }
  // Missing Git should fall back without creating a cache directory.
  git(root, "--version");
  const parent = dirname(target);
  mkdirSync(parent, { recursive: true });
  const stage = mkdtempSync(join(parent, ".pibuff-catalog-"));
  try {
    git(parent, "clone", "--depth", "1", "--single-branch", "--no-tags", "--no-recurse-submodules", url, stage);
    renameSync(stage, target);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export async function loadCatalog({ base = root, url = readRepositoryUrl(base), cacheDir, onCached } = {}) {
  if (!url) return { dir: base, source: "local", resources: discoverResources(base) };
  const target = cacheDir ?? defaultCacheDir(url);
  let cached = false;
  try {
    cached = cachedClone(url, target);
    if (cached && onCached) {
      // A stale catalog or selector must never prevent the authoritative refresh.
      try { onCached(discoverResources(target)); } catch {}
    }
    await refreshClone(url, target, cached);
    return { dir: target, source: "upstream", resources: discoverResources(target) };
  } catch (error) {
    const reason = (error.stderr || error.message || "git failed").toString().trim().split("\n")[0];
    try {
      if (!cached) throw error;
      return {
        dir: target,
        source: "cache",
        warning: `could not refresh upstream catalog (${reason}); using cached catalog.`,
        resources: discoverResources(target),
      };
    } catch {
      return {
        dir: base,
        source: "local",
        warning: `could not refresh upstream catalog (${reason}); using bundled catalog.`,
        resources: discoverResources(base),
      };
    }
  }
}
