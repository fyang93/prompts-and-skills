import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gitRepository } from "./packages.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

// Keep the picker terse. The catalog test checks these paths against the kit.
const entries = [
  ["skills/agent-delegation", "Delegate work in Herdr or Tern"],
  ["skills/agent-link", "Share files and messages between agents"],
  ["skills/bilibili-download", "Save Bilibili videos as MP4"],
  ["skills/bitter-lesson", "Test assumptions against project goals"],
  ["skills/transcribe", "Transcribe audio or video via Doubao Cloud"],

  ["prompts/khazix/reduce-architecture-entropy.md", "Refactor in verifiable steps"],
  ["prompts/poteto/audit-agent-context.md", "Turn agent instructions into checks"],
  ["prompts/poteto/reframe.md", "Rephrase requests in domain terms"],
  ["prompts/poteto/sharpen.md", "Clarify a task without expanding it"],
  ["prompts/setup-flake.md", "Set up a Nix development environment"],
  ["prompts/tune-pi-context.md", "Tune context limits and codemode"],
];

export const resources = entries.map(([path, description]) => ({
  kind: path.split("/")[0], name: basename(path, ".md"), source: resolve(root, path), description,
}));

// Ship the kit's .gitmodules: no checkout or Git executable needed to browse.
const modules = readFileSync(resolve(root, ".gitmodules"), "utf8");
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
  resources.push({ kind: "packages", name, source: "git:" + repo.path, description: fields.description || repo.path });
}

const kindOrder = [...new Set(resources.map(item => item.kind))];
resources.sort((a, b) => kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind) || a.name.localeCompare(b.name, "en"));
