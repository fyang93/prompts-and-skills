import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { discoverResources, loadCatalog } from "../../cli/catalog.mjs";
import { installFakeNpx } from "./fake-npx.mjs";
import { formatHelp, parseOptions } from "../../cli/options.mjs";

const resources = discoverResources(resolve("."));

test("the catalog keeps category order and lists each category by display name", () => {
  const expected = ["skills", "prompts", "packages"].flatMap(kind =>
    resources.filter(item => item.kind === kind).sort((a, b) => a.name.localeCompare(b.name, "en"))
  );
  assert.deepEqual(resources, expected);
});

test("the picker covers the kit exactly, including nested prompts and Git submodules", () => {
  const files = execFileSync("git", ["ls-files", "skills", "prompts"], { encoding: "utf8" }).split("\n");
  const paths = files.filter(path => /^skills\/[^/]+\/SKILL\.md$|^prompts\/.+\.md$/.test(path));
  const modules = existsSync(".gitmodules") ? execFileSync("git", ["config", "-f", ".gitmodules", "--list"],
    { encoding: "utf8" }).split("\n").filter(line => /^submodule\..*\.path=/.test(line)) : [];
  const expected = [...paths];
  for (const line of modules) {
    const [, key, path] = /^(.*)\.path=(.+)$/.exec(line);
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
  const names = new Set();
  for (const { kind, name, source } of resources) {
    const key = kind + "/" + name;
    assert.ok(!names.has(key), `Duplicate install target ${key} at ${source}`);
    names.add(key);
  }
});

test("catalog selectors follow discovered module paths and URLs", t => {
  const root = mkdtempSync(join(tmpdir(), "pibuff-catalog-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, ".gitmodules"), `[submodule "old-name"]
  url = git@github.com:another/pi-renamed.git
  path = packages/new-name
[submodule "other"]
  path = tools/ignored
  url = https://github.com/another/ignored.git
`);
  const catalog = discoverResources(root);
  assert.match(formatHelp(catalog), /--package new-name$/);
  assert.throws(() => parseOptions(["--package", "pi-search"], catalog), /Unknown/);
  for (const args of [["--package", "new-name"], ["--package", "*"], ["--all"]]) {
    const packages = parseOptions(args, catalog).selected.filter(item => item.kind === "packages");
    assert.deepEqual(packages.map(item => item.source), ["git:github.com/another/pi-renamed"]);
  }
});

test("the npm artifact is independent of resource files, metadata and artwork", t => {
  const root = mkdtempSync(join(tmpdir(), "pibuff-pack-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pack = cwd => JSON.parse(execFileSync("npm", ["pack", "--ignore-scripts", "--json",
    "--pack-destination", root], { cwd }))[0];
  const original = pack(".");
  const paths = original.files.map(file => file.path);
  assert.ok(paths.includes("cli/pibuff.mjs"));
  for (const path of paths) {
    assert.match(path, /^(?:cli\/[^/]+\.mjs|assets\/pi-buff\.svg|LICENSE|README(?:\.zh)?\.md|package\.json)$/);
  }
  const copy = join(root, "copy");
  for (const path of paths) cpSync(path, join(copy, path));
  for (const path of [".gitmodules", "assets/demo.svg", "skills/demo/SKILL.md", "prompts/demo.md",
    "packages/demo/index.js", "CATALOG.md", "CATALOG.zh.md"]) {
    mkdirSync(dirname(join(copy, path)), { recursive: true });
    writeFileSync(join(copy, path), "changed");
  }
  assert.equal(pack(copy).integrity, original.integrity);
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

  const found = discoverResources(root).map(({ kind, name, description }) => ({ kind, name, description }));
  assert.deepEqual(found, [
    { kind: "skills", name: "fresh-skill", description: "Do something new" },
    { kind: "prompts", name: "custom", description: "A custom prompt" },
    { kind: "prompts", name: "plain", description: "plain" },
  ]);
});

test("a prompt collision does not hide unrelated upstream resources", t => {
  const root = mkdtempSync(join(tmpdir(), "pibuff-duplicate-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "prompts/nested"), { recursive: true });
  writeFileSync(join(root, ".gitmodules"), "");
  for (const file of ["demo.md", "nested/demo.md"]) writeFileSync(join(root, "prompts", file), "test");
  mkdirSync(join(root, "skills/other"), { recursive: true });
  writeFileSync(join(root, "skills/other/SKILL.md"), "new");
  assert.ok(discoverResources(root).some(item => item.kind === "skills" && item.name === "other"));
});

test("cli discovers and installs added, removed, or renamed resources from upstream without republishing", t => {
  const root = mkdtempSync(join(tmpdir(), "pibuff-upstream-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const upstream = join(root, "upstream");
  const kit = join(root, "kit");
  const project = join(root, "project");
  const home = join(root, "home");
  const env = {
    ...process.env,
    HOME: home,
    XDG_CACHE_HOME: join(root, "cache"),
    XDG_STATE_HOME: "",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
  };
  const bin = join(root, "bin");
  installFakeNpx(bin, { sourceRoot: upstream });
  env.PATH = bin + ":" + env.PATH;
  env.FAKE_NPX_SOURCE = upstream;
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { env, encoding: "utf8" });
  const run = (...args) => {
    const result = spawnSync(process.execPath, [join(kit, "cli/pibuff.mjs"), ...args], {
      cwd: project, env, encoding: "utf8", timeout: 10000,
    });
    assert.ifError(result.error);
    return result;
  };

  for (const dir of [upstream, kit, project, home]) mkdirSync(dir, { recursive: true });
  cpSync("cli", join(kit, "cli"), { recursive: true });
  symlinkSync(resolve("node_modules"), join(kit, "node_modules"), "dir");
  writeFileSync(join(kit, "package.json"), JSON.stringify({
    name: "pibuff",
    version: "0.0.1",
    repository: { type: "git", url: pathToFileURL(upstream).href },
  }));

  git(root, "config", "--global", "user.email", "test@example.com");
  git(root, "config", "--global", "user.name", "Test");
  git(upstream, "init", "-q", "-b", "main");
  mkdirSync(join(upstream, "skills/alpha"), { recursive: true });
  writeFileSync(join(upstream, "skills/alpha/SKILL.md"), "---\ndescription: Alpha skill\n---\n");
  mkdirSync(join(upstream, "prompts"), { recursive: true });
  writeFileSync(join(upstream, "prompts/hello.md"), "---\ndescription: Hello prompt\n---\nHi\n");
  writeFileSync(join(upstream, ".gitmodules"), `[submodule "packages/ext-a"]
  path = packages/ext-a
  url = https://github.com/example/ext-a.git
  description = Extension A
`);
  git(upstream, "add", ".");
  git(upstream, "commit", "-qm", "initial");

  let helpResult = run("--help");
  assert.equal(helpResult.status, 0, helpResult.stderr);
  assert.match(helpResult.stdout, /--skill alpha$/m);
  assert.match(helpResult.stdout, /--prompt hello$/m);
  assert.match(helpResult.stdout, /--package ext-a$/m);

  // Add new resources and remove an existing package upstream without touching kit.
  mkdirSync(join(upstream, "skills/beta"), { recursive: true });
  writeFileSync(join(upstream, "skills/beta/SKILL.md"), "---\ndescription: Beta skill\n---\n");
  writeFileSync(join(upstream, "prompts/world.md"), "---\ndescription: World prompt\n---\nWorld\n");
  writeFileSync(join(upstream, ".gitmodules"), `[submodule "packages/ext-b"]
  path = packages/ext-b
  url = https://github.com/example/ext-b.git
  description = Extension B
`);
  git(upstream, "add", ".");
  git(upstream, "commit", "-qm", "update catalog");

  helpResult = run("--help");
  assert.equal(helpResult.status, 0, helpResult.stderr);
  assert.match(helpResult.stdout, /--skill alpha, beta$/m);
  assert.match(helpResult.stdout, /--prompt hello, world$/m);
  assert.match(helpResult.stdout, /--package ext-b$/m);
  assert.doesNotMatch(helpResult.stdout, /ext-a/);

  const installResult = run("--skill", "beta", "--prompt", "world", "--project", "-y");
  assert.equal(installResult.status, 0, installResult.stderr);
  assert.ok(existsSync(join(project, ".agents/skills/beta/SKILL.md")));
  const installed = join(project, ".pi/prompts/world.md");
  assert.equal(readFileSync(installed, "utf8"), "---\ndescription: World prompt\n---\nWorld\n");

  // Cached help is usable but cached prompts must never overwrite an installation.
  rmSync(upstream, { recursive: true });
  const cached = run("--help");
  assert.equal(cached.status, 0, cached.stderr);
  assert.match(cached.stderr, /using cached catalog/);
  assert.match(cached.stdout, /--package ext-b$/m);
  for (const command of ["check", "update"]) {
    const offline = run(command, "--project", "--prompt", "world", "-y");
    assert.equal(offline.status, 0, offline.stderr);
    assert.match(offline.stdout, /world — .*upstream unavailable/);
    assert.doesNotMatch(offline.stdout, /update available/);
    assert.match(readFileSync(installed, "utf8"), /World prompt/);
  }

  rmSync(env.XDG_CACHE_HOME, { recursive: true });
  for (const args of [["--help"], ["--prompt", "world", "-p", "-y"], ["update", "-p", "-y"]]) {
    const failed = run(...args);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /catalog.*no usable cache/i);
    assert.doesNotMatch(failed.stderr, /Cloning into/);
    assert.match(readFileSync(installed, "utf8"), /World prompt/);
  }
});

test("only a verified, clean cache may substitute for an unreachable upstream", async t => {
  const root = mkdtempSync(join(tmpdir(), "pibuff-fallback-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const upstream = join(root, "upstream");
  const cacheDir = join(root, "cache/repo");
  mkdirSync(upstream, { recursive: true });

  execFileSync("git", ["-C", upstream, "init", "-q", "-b", "main"]);
  execFileSync("git", ["-C", upstream, "config", "user.email", "test@example.com"]);
  execFileSync("git", ["-C", upstream, "config", "user.name", "Test"]);
  const url = pathToFileURL(upstream).href;
  await assert.rejects(loadCatalog({ url, cacheDir }), /no usable cache/);
  assert.ok(!existsSync(cacheDir), "never publish an unborn checkout as a cache");
  mkdirSync(join(upstream, "prompts"), { recursive: true });
  writeFileSync(join(upstream, "prompts/cached-only.md"), "---\ndescription: Cached\n---\n");
  writeFileSync(join(upstream, ".gitmodules"), "");
  execFileSync("git", ["-C", upstream, "add", "."]);
  execFileSync("git", ["-C", upstream, "commit", "-qm", "init"]);

  await assert.rejects(loadCatalog({ url: pathToFileURL(join(root, "missing")).href, cacheDir }), /no usable cache/);
  await assert.rejects(loadCatalog({ url: "", cacheDir }), /repository/i);

  // Populate cache, then remove upstream -> cache fallback.
  let previews = 0;
  const opts = { url, onCached: () => previews++ };
  const fresh = await loadCatalog({ ...opts, cacheDir });
  assert.equal(fresh.source, "upstream");
  assert.deepEqual(fresh.resources.map(r => r.name), ["cached-only"]);

  // Neither a cache nested under a repository nor a modified cache is safe to replace.
  const nested = join(upstream, "unrelated");
  mkdirSync(nested);
  writeFileSync(join(nested, "keep"), "local");
  await assert.rejects(loadCatalog({ ...opts, cacheDir: nested }), /modified catalog cache/);
  assert.equal(readFileSync(join(nested, "keep"), "utf8"), "local");
  const extra = join(cacheDir, "untracked");
  writeFileSync(extra, "local");
  await assert.rejects(loadCatalog({ ...opts, cacheDir }), /modified catalog cache/);
  assert.equal(readFileSync(extra, "utf8"), "local");
  rmSync(extra);

  rmSync(upstream, { recursive: true, force: true });
  assert.equal(previews, 0, "only a verified clean cache may be used to start lookups");
  const cacheFallback = await loadCatalog({ ...opts, cacheDir });
  assert.equal(previews, 1);
  assert.equal(cacheFallback.source, "cache");
  assert.match(cacheFallback.warning, /cached catalog/);
  assert.deepEqual(cacheFallback.resources.map(r => r.name), ["cached-only"]);
});

test("loadCatalog handles a symlinked cache parent directory while still rejecting a leaf symlink", async t => {
  const root = mkdtempSync(join(tmpdir(), "pibuff-symlink-cache-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const upstream = join(root, "upstream");
  const realParent = join(root, "real-parent");
  const linkParent = join(root, "link-parent");
  mkdirSync(upstream, { recursive: true });
  mkdirSync(realParent, { recursive: true });
  symlinkSync(realParent, linkParent, "dir");

  execFileSync("git", ["-C", upstream, "init", "-q", "-b", "main"]);
  execFileSync("git", ["-C", upstream, "config", "user.email", "test@example.com"]);
  execFileSync("git", ["-C", upstream, "config", "user.name", "Test"]);
  mkdirSync(join(upstream, "prompts"), { recursive: true });
  writeFileSync(join(upstream, "prompts/v1.md"), "v1\n");
  writeFileSync(join(upstream, ".gitmodules"), "");
  execFileSync("git", ["-C", upstream, "add", "."]);
  execFileSync("git", ["-C", upstream, "commit", "-qm", "v1"]);

  const url = pathToFileURL(upstream).href;
  const cacheDir = join(linkParent, "repo");
  const first = await loadCatalog({ url, cacheDir });
  assert.equal(first.source, "upstream");
  assert.deepEqual(first.resources.map(r => r.name), ["v1"]);

  writeFileSync(join(upstream, "prompts/v2.md"), "v2\n");
  execFileSync("git", ["-C", upstream, "add", "."]);
  execFileSync("git", ["-C", upstream, "commit", "-qm", "v2"]);

  const second = await loadCatalog({ url, cacheDir });
  assert.equal(second.source, "upstream");
  assert.deepEqual(second.resources.map(r => r.name), ["v1", "v2"]);

  // A leaf symlink cache target must still be rejected.
  const leafLink = join(root, "leaf-link");
  symlinkSync(join(realParent, "repo"), leafLink, "dir");
  await assert.rejects(loadCatalog({ url, cacheDir: leafLink }), /symlink/);
});
