import { readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
  const skillsDir = resolve(base, "skills");
  for (const entry of readEntries(skillsDir)) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const skillDir = join(skillsDir, entry.name);
    const skillFile = join(skillDir, "SKILL.md");
    try {
      const description = frontmatterDescription(skillFile) || entry.name;
      items.push({ kind: "skills", name: entry.name, source: skillDir, description });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  function visitPrompts(dir, rel) {
    for (const entry of readEntries(dir)) {
      if (entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      const key = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        visitPrompts(full, key);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        const description = frontmatterDescription(full) || basename(entry.name, ".md");
        items.push({ kind: "prompts", name: basename(entry.name, ".md"), source: full, description });
      }
    }
  }
  visitPrompts(resolve(base, "prompts"), "");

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
