import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { discoverResources, resources } from "../../cli/catalog.mjs";

test("the catalog keeps category order and lists each category by display name", () => {
  const expected = ["skills", "prompts", "packages"].flatMap(kind =>
    resources.filter(item => item.kind === kind).sort((a, b) => a.name.localeCompare(b.name, "en"))
  );
  assert.deepEqual(resources, expected);
});

test("the picker covers the kit exactly, including nested prompts and Git submodules", () => {
  const files = execFileSync("git", ["ls-files", "skills", "prompts"], { encoding: "utf8" }).split("\n");
  const paths = files.filter(path => /^skills\/[^/]+\/SKILL\.md$|^prompts\/.+\.md$/.test(path));
  const modules = execFileSync("git", ["config", "-f", ".gitmodules", "--get-regexp", "^submodule\\..*\\.path$"],
    { encoding: "utf8" }).trim().split("\n");
  const expected = [...paths];
  for (const line of modules) {
    const [, key, path] = /^(.*)\.path (.+)$/.exec(line);
    if (!path.startsWith("packages/")) continue;
    const url = execFileSync("git", ["config", "-f", ".gitmodules", "--get", key + ".url"], { encoding: "utf8" }).trim();
    expected.push(path + " " + url.replace(/^(?:https:\/\/|git@)/, "").replace(":", "/").replace(/\.git$/, ""));
  }
  const actual = resources.map(({ kind, name, source, description }) => {
    assert.ok(description.trim());
    if (kind === "packages") {
      return `packages/${name} ${source.slice(4)}`;
    }
    return relative(".", source).replaceAll("\\", "/") + (kind === "skills" ? "/SKILL.md" : "");
  });
  assert.deepEqual(actual.sort(), expected.sort());
  assert.equal(new Set(resources.map(item => item.kind + "/" + item.name)).size, resources.length);
});

test("a standalone CLI follows module paths and URLs, not a hardcoded name, owner or checkout", async t => {
  const root = mkdtempSync(join(tmpdir(), "pibuff-catalog-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync("cli", join(root, "cli"), { recursive: true });
  writeFileSync(join(root, ".gitmodules"), `[submodule "old-name"]
  url = git@github.com:another/pi-renamed.git
  path = packages/new-name
[submodule "other"]
  path = tools/ignored
  url = https://github.com/another/ignored.git
`);
  const { parseOptions, help } = await import(pathToFileURL(join(root, "cli/options.mjs")));
  assert.match(help, /--package new-name$/);
  assert.throws(() => parseOptions(["--package", "pi-search"]), /Unknown/);
  for (const args of [["--package", "new-name"], ["--package", "*"], ["--all"]]) {
    const packages = parseOptions(args).selected.filter(item => item.kind === "packages");
    assert.deepEqual(packages.map(item => item.source), ["git:github.com/another/pi-renamed"]);
  }
});

test("npm ships the CLI and complete skill and prompt files, not working files or extensions", () => {
  const [pack] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--ignore-scripts", "--json"]));
  const paths = pack.files.map(file => file.path);
  assert.ok(paths.includes("cli/pibuff.mjs"));
  assert.ok(paths.includes(".gitmodules"));
  const tracked = execFileSync("git", ["ls-files", "skills", "prompts"], { encoding: "utf8" }).trim().split("\n");
  const assets = tracked.filter(path => !path.startsWith("skills/herdr-delegation/"));
  assert.deepEqual(paths.filter(path => /^(skills|prompts)\//.test(path)).sort(), assets.sort());
  assert.ok(!paths.some(path => /^(\.pi|packages|tests)\//.test(path)));
});

test("skills and prompts are discovered from the filesystem with frontmatter fallback", t => {
  const root = mkdtempSync(join(tmpdir(), "pibuff-discover-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "skills/fresh-skill"), { recursive: true });
  writeFileSync(join(root, "skills/fresh-skill/SKILL.md"), "---\nname: fresh-skill\ndescription: \"Do something new\"\n---\n");
  mkdirSync(join(root, "skills/not-a-skill/scripts"), { recursive: true });
  mkdirSync(join(root, "prompts/nested"), { recursive: true });
  writeFileSync(join(root, "prompts/nested/custom.md"), "---\ndescription: 'A custom prompt'\n---\nBody\n");
  writeFileSync(join(root, "prompts/plain.md"), "No frontmatter\n");
  writeFileSync(join(root, ".gitmodules"), "");

  const found = discoverResources(root).map(({ kind, name, description }) => ({ kind, name, description }));
  assert.deepEqual(found, [
    { kind: "skills", name: "fresh-skill", description: "Do something new" },
    { kind: "prompts", name: "custom", description: "A custom prompt" },
    { kind: "prompts", name: "plain", description: "plain" },
  ]);
});
