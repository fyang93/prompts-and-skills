import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resources } from "../../cli/catalog.mjs";
import { install, installation, installationScopes, uninstall } from "../../cli/install.mjs";
import { changes, picker, resourceLabel } from "../../cli/ui.mjs";
import { installFakeNpx } from "./fake-npx.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "pibuff-state-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, "project");
  const home = join(dir, "user");
  const scopes = installationScopes(project, home);
  // Keep even custom global Pi and XDG paths inside the test.
  const [local, global] = scopes;
  global.dir = join(home, "custom");
  global.lock = join(global.agents, ".skill-lock.json");
  const bin = join(dir, "bin");
  installFakeNpx(bin, { sourceRoot: dir });
  const prevPath = process.env.PATH;
  const prevHome = process.env.HOME;
  const prevXdg = process.env.XDG_STATE_HOME;
  const prevSource = process.env.FAKE_NPX_SOURCE;
  process.env.PATH = bin + ":" + prevPath;
  process.env.HOME = home;
  process.env.XDG_STATE_HOME = "";
  process.env.FAKE_NPX_SOURCE = dir;
  t.after(() => {
    process.env.PATH = prevPath;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevXdg === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = prevXdg;
    if (prevSource === undefined) delete process.env.FAKE_NPX_SOURCE;
    else process.env.FAKE_NPX_SOURCE = prevSource;
  });
  const skill = { name: "demo", description: "Example", kind: "skills", source: join(dir, "skills/demo") };
  mkdirSync(skill.source, { recursive: true });
  const write = (dir, text) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), text);
  };
  write(skill.source, "original");
  const target = join(local.agents, "skills/demo");
  const legacy = join(local.dir, "skills/demo");
  return { project, scopes, local, global, skill, write, target, legacy };
}

test("the picker sees both scopes, legacy Pi skills and external installs without writing", async t => {
  const { project, scopes, local, global, skill, write, target, legacy } = fixture(t);
  write(legacy, "original");
  write(join(global.agents, "skills/demo"), "original");
  assert.match(resourceLabel(skill, scopes), /\[project, ext\] \[global, ext\]/);
  assert.equal(await install(skill, local), "unchanged");
  assert.equal(await install(skill, global), "unchanged");
  assert.deepEqual(readdirSync(project), [".pi"]);
  assert.ok(!existsSync(target));
  assert.ok(!existsSync(global.dir));
  assert.deepEqual(readdirSync(join(global.agents, "skills")), ["demo"]);
  assert.equal(installation(skill, local).path, legacy);
});

test("only a known baseline distinguishes an update from local edits; neither is overwritten", async t => {
  const { local, skill, write, target, legacy } = fixture(t);
  assert.equal(await install(skill, local), "installed");
  write(skill.source, "upstream");
  assert.equal(installation(skill, local).status, "update available");
  assert.match(await install(skill, local), /skipped: update available/);
  assert.equal(readFileSync(join(target, "SKILL.md"), "utf8"), "original");
  write(target, "custom");
  assert.equal(installation(skill, local).status, "modified");
  await assert.rejects(install(skill, local), /modified/);
  assert.equal(readFileSync(join(target, "SKILL.md"), "utf8"), "custom");
  assert.ok(!existsSync(legacy));
  assert.ok(!existsSync(local.dir));
  assert.ok(existsSync(local.lock));
  assert.ok(!readdirSync(join(local.agents, "skills")).some(name => name.startsWith(".pibuff-")));
});

test("external skills: unknown baseline, npx skills v2 hash and unrelated same-name lock", async t => {
  const { local, skill, write, target } = fixture(t);
  write(target, "original");
  write(skill.source, "upstream");
  assert.equal(installation(skill, local).status, "unknown");
  await assert.rejects(install(skill, local), /unknown/);

  const demo = {
    source: "norepfy/pi-kit", sourceType: "github", skillPath: "skills/demo/SKILL.md",
    computedHash: "6dfba090e0c43ded7b8e261b79ff801e760ac5a6e02eae2b8507b74bb50aad7e",
  };
  const save = () => writeFileSync(local.lock, JSON.stringify({ version: 2, skills: { demo } }));
  save();
  assert.equal(installation(skill, local).status, "update available");
  write(target, "edited");
  assert.equal(installation(skill, local).status, "modified");
  write(target, "upstream");
  demo.source = "other/repo";
  save();
  await assert.rejects(install(skill, local), /different source/);
  assert.deepEqual(readdirSync(join(local.agents, "skills")), ["demo"]);
});

test("project and global copies are independent; old paths and settings are never written", async t => {
  const { local, global, skill, legacy, target } = fixture(t);
  mkdirSync(local.dir, { recursive: true });
  writeFileSync(join(local.dir, "settings.json"), '{"theme":"dark"}');
  assert.equal(await install(skill, global), "installed");
  assert.equal(installation(skill, local).status, "new");
  assert.equal(await install(skill, local), "installed");
  assert.ok(existsSync(target) && existsSync(join(global.agents, "skills/demo/SKILL.md")));
  assert.ok(!existsSync(legacy) && !existsSync(global.dir));
  assert.deepEqual(readdirSync(local.dir), ["settings.json"]);
  assert.equal(readFileSync(join(local.dir, "settings.json"), "utf8"), '{"theme":"dark"}');
});

test("never copy through a symlinked .agents or skills directory", async t => {
  const { local, skill, project } = fixture(t);
  mkdirSync(project);
  symlinkSync(skill.source, local.agents);
  await assert.rejects(install(skill, local), /symlink/);
  rmSync(local.agents);
  mkdirSync(local.agents);
  symlinkSync(skill.source, join(local.agents, "skills"));
  await assert.rejects(install(skill, local), /symlink/);
  assert.deepEqual(readdirSync(skill.source), ["SKILL.md"]);
});

test("configured paths and filtered Git packages are recognized before a mixed install", async t => {
  const { local, skill, project, target } = fixture(t);
  mkdirSync(local.dir, { recursive: true });
  cpSync(skill.source, join(project, "skills/demo"), { recursive: true });
  const pkg = { kind: "packages", name: "pi-wake", source: "git:github.com/norepfy/pi-wake" };
  const settings = JSON.stringify({ skills: ["../skills/demo/SKILL.md"], packages: [{ source: pkg.source, skills: [] }] });
  writeFileSync(join(local.dir, "settings.json"), settings);
  assert.equal(await install(skill, local), "unchanged");
  assert.ok(!existsSync(target));
  assert.equal(await install(pkg, local), "skipped: already registered");
  assert.equal(readFileSync(join(local.dir, "settings.json"), "utf8"), settings);
  writeFileSync(join(local.dir, "settings.json"), JSON.stringify({ packages: [{ source: pkg.source, extensions: [] }] }));
  await assert.rejects(install(pkg, local), /disabled/);
});

test("skill discovery descends into categories but stops at a parent SKILL.md", async t => {
  const { local, global, scopes, skill, project, target } = fixture(t);
  const root = join(project, "library");
  const group = join(root, "nested/tools");
  const path = join(group, "demo");
  cpSync(skill.source, path, { recursive: true });
  mkdirSync(local.dir);
  writeFileSync(join(local.dir, "settings.json"), '{"skills":["../library"]}');
  assert.deepEqual(picker([skill], scopes, local).initialValues, []);
  assert.equal(picker([skill], scopes, local).options.Skills[0].tinted, true);
  assert.deepEqual(picker([skill], scopes, global).initialValues, []);
  assert.equal(picker([skill], scopes, global).options.Skills[0].tinted, true);
  assert.equal(installation(skill, local).path, path);
  assert.equal(await install(skill, local), "unchanged");
  await assert.rejects(uninstall(skill, local), /Externally managed/);
  assert.ok(!existsSync(target));
  writeFileSync(join(group, "SKILL.md"), "parent");
  assert.equal(installation(skill, local).status, "new");
  cpSync(skill.source, join(global.agents, "skills/category/demo"), { recursive: true });
  assert.deepEqual(picker([skill], scopes, global).initialValues, []);
  assert.equal(picker([skill], scopes, global).options.Skills[0].tinted, true);
});

test("local package references use the checkout origin, never its name alone", async t => {
  const { project, scopes, local, global } = fixture(t);
  const item = resources.find(item => item.name === "pi-search");
  const cwd = join(project, "packages/pi-search");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(local.dir);
  const settings = join(local.dir, "settings.json");
  const entry = { source: "../packages/pi-search" };
  const config = JSON.stringify({ packages: [entry] });
  writeFileSync(settings, config);
  writeFileSync(join(cwd, "package.json"), '{"name":"@norepfy/pi-search"}');
  const git = (...args) => execFileSync("git", args, { cwd });
  git("init", "-q");
  git("remote", "add", "origin", "https://github.com/other/pi-search.git");
  assert.equal(installation(item, local).status, "different source");
  assert.deepEqual(picker([item], scopes, local).initialValues, []);
  git("remote", "set-url", "origin", "git@github.com:norepfy/pi-search.git");
  assert.deepEqual(picker([item], scopes, local).initialValues, []);
  assert.equal(picker([item], scopes, local).options.Packages[0].tinted, true);
  assert.deepEqual(picker([item], scopes, global).initialValues, []);
  assert.equal(picker([item], scopes, global).options.Packages[0].tinted, true);
  assert.equal(installation(item, local).managed, false);
  assert.match(await install(item, local), /already registered/);
  await assert.rejects(uninstall(item, local), /Externally managed/);
  assert.equal(readFileSync(settings, "utf8"), config);
  assert.ok(existsSync(join(cwd, "package.json")));
  writeFileSync(settings, JSON.stringify({ packages: [{ ...entry, extensions: [] }] }));
  assert.equal(installation(item, local).status, "disabled");
});

test("configured prompt directories preselect nested templates without installing duplicate files", async t => {
  const { project, local, global, scopes } = fixture(t);
  const prompts = resources.filter(item => item.kind === "prompts");
  mkdirSync(local.dir, { recursive: true });
  cpSync("prompts", join(project, "prompts"), { recursive: true });
  writeFileSync(join(local.dir, "settings.json"), '{"prompts":["../prompts"]}');
  const localList = picker(prompts, scopes, local);
  assert.deepEqual(localList.initialValues, []);
  assert.ok(localList.options.Prompts.every(opt => opt.tinted));
  const globalList = picker(prompts, scopes, global);
  assert.deepEqual(globalList.initialValues, []);
  assert.ok(globalList.options.Prompts.every(opt => opt.tinted));
  const item = prompts.find(item => item.name === "sharpen");
  const path = join(project, "prompts/poteto/sharpen.md");
  assert.equal(installation(item, local).path, path);
  assert.equal(await install(item, local), "unchanged");
  await assert.rejects(uninstall(item, local), /Externally managed/);
  assert.ok(existsSync(path));
  assert.ok(!existsSync(join(local.dir, "prompts")));
});

test("prompt recursion is limited to configured directories and skips hidden and symlinked trees", t => {
  const { project, local } = fixture(t);
  const item = resources.find(item => item.kind === "prompts" && item.name === "sharpen");
  const library = join(project, "library");
  mkdirSync(library, { recursive: true });
  for (const dir of [join(local.dir, "prompts/nested"), join(library, ".hidden"), join(library, "node_modules")]) {
    mkdirSync(dir, { recursive: true });
    cpSync(item.source, join(dir, "sharpen.md"));
  }
  symlinkSync(join(local.dir, "prompts/nested"), join(library, "link"));
  writeFileSync(join(local.dir, "settings.json"), '{"prompts":["../library"]}');
  assert.equal(installation(item, local).status, "new");
  const path = join(library, "a/b/sharpen.md");
  cpSync(item.source, path);
  assert.equal(installation(item, local).path, path);
  writeFileSync(path, "not the same template");
  assert.equal(installation(item, local).status, "unknown");
});

test("only the chosen scope initializes switches and only toggles become changes", async t => {
  const { scopes, local, global, skill, project, target } = fixture(t);
  const prompt = { kind: "prompts", name: "demo", source: join(skill.source, "SKILL.md"), description: "test" };
  const items = [skill, prompt];
  await install(skill, global);
  const list = picker(items, scopes, local);
  assert.deepEqual(list.initialValues, []);
  assert.match(list.options.Skills[0].label, /\[global\]/);
  assert.deepEqual(picker(items, scopes, global).initialValues, [skill]);
  assert.ok(!existsSync(project));
  await install(skill, local);
  const { initialValues } = picker(items, scopes, local);
  assert.deepEqual(initialValues, [skill]);
  assert.deepEqual(changes(initialValues, [skill]), { selected: [], remove: [] });
  assert.deepEqual(changes(initialValues, []), { selected: [], remove: [skill] });
  const plan = changes(initialValues, [prompt]);
  assert.deepEqual(plan, { selected: [prompt], remove: [skill] });
  for (const item of plan.selected) await install(item, local);
  for (const item of plan.remove) assert.equal(await uninstall(item, local), "uninstalled");
  assert.ok(!existsSync(target));
  assert.deepEqual(readdirSync(join(local.agents, "skills")), []);
  assert.deepEqual(picker(items, scopes, global).initialValues, [skill]);
  assert.deepEqual(picker(items, scopes, local).initialValues, [prompt]);
  assert.equal(await uninstall(prompt, local), "uninstalled");
  assert.deepEqual(readdirSync(join(local.dir, "prompts")), []);
  assert.equal(await uninstall(prompt, local), "unchanged");
});

test("uninstall delegates skills to npx skills and protects external or different-source copies", async t => {
  const { scopes, local, skill, target, write, legacy } = fixture(t);
  await install(skill, local);
  const { initialValues } = picker([skill], scopes, local);
  assert.deepEqual(initialValues, [skill]);
  write(target, "changed after selection");
  await assert.rejects(uninstall(skill, local), /modified/);
  write(target, "original");
  write(skill.source, "upstream");
  assert.equal(await uninstall(skill, local), "uninstalled");
  assert.ok(!existsSync(target));
  write(legacy, "upstream");
  await assert.rejects(uninstall(skill, local), /Externally managed/);
  write(target, "upstream");
  await assert.rejects(uninstall(skill, local), /Externally managed/);
  writeFileSync(local.lock, '{"skills":{"demo":{"source":"another/kit"}}}');
  assert.deepEqual(picker([skill], scopes, local).initialValues, []);
  await assert.rejects(uninstall(skill, local), /different source/);
  assert.ok(existsSync(legacy) && existsSync(target));
});

test("a project install from the home directory cannot accidentally become global", async t => {
  const { project, skill } = fixture(t);
  const [local] = installationScopes(project, project);
  await assert.rejects(install(skill, local), /would be global/);
  assert.ok(!existsSync(join(project, ".agents")));
});

test("global skills with 40-char git tree SHA skillFolderHash detect updates and edits", async t => {
  const { global, skill, write } = fixture(t);
  const target = join(global.agents, "skills/demo");
  write(target, "original");
  write(skill.source, "upstream");
  // Compute real git tree SHA-1 in an isolated temp repo so this repo's .git is never touched.
  const repo = mkdtempSync(join(tmpdir(), "pibuff-tree-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "--bare", "-q", repo]);
  const env = { ...process.env, GIT_DIR: repo };
  const blob = execFileSync("git", ["hash-object", "--stdin"], { input: "original", encoding: "utf8", env }).trim();
  const tree = execFileSync("git", ["mktree", "--missing"], { input: `100644 blob ${blob}\tSKILL.md\n`, encoding: "utf8", env }).trim();
  mkdirSync(join(global.agents), { recursive: true });
  writeFileSync(global.lock, JSON.stringify({
    version: 3,
    skills: { demo: { source: "norepfy/pi-buff", skillPath: "skills/demo/SKILL.md", skillFolderHash: tree } },
  }));
  assert.equal(installation(skill, global).status, "update available");
  write(target, "edited");
  assert.equal(installation(skill, global).status, "modified");
});

test("differing prompts are unchecked in picker and refused by uninstall", async t => {
  const { scopes, local, project } = fixture(t);
  const source = join(project, "..", "prompt-demo.md");
  writeFileSync(source, "upstream prompt");
  const prompt = { name: "demo", description: "Example", kind: "prompts", source };
  const target = join(local.dir, "prompts/demo.md");
  mkdirSync(join(local.dir, "prompts"), { recursive: true });
  writeFileSync(target, "my custom prompt");
  assert.equal(installation(prompt, local).status, "update available");
  assert.deepEqual(picker([prompt], scopes, local).initialValues, []);
  await assert.rejects(uninstall(prompt, local), /Conflict \(update available\): refusing to remove/);
  assert.equal(readFileSync(target, "utf8"), "my custom prompt");
});
