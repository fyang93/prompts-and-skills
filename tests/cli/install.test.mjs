import assert from "node:assert/strict";
import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { install, installationScopes, uninstall } from "../../cli/install.mjs";
import { installFakeNpx } from "./fake-npx.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "pibuff-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, scope: installationScopes(root)[0] };
}

test("skills delegate install to npx skills and never merge into a modified tree", async t => {
  const { root, scope } = fixture(t);
  const path = process.env.PATH;
  const fakeSource = process.env.FAKE_NPX_SOURCE;
  t.after(() => {
    process.env.PATH = path;
    if (fakeSource === undefined) delete process.env.FAKE_NPX_SOURCE;
    else process.env.FAKE_NPX_SOURCE = fakeSource;
  });
  const bin = join(root, "bin");
  installFakeNpx(bin, { sourceRoot: root });
  process.env.PATH = bin + ":" + path;
  process.env.FAKE_NPX_SOURCE = root;

  const source = join(root, "skills/demo");
  mkdirSync(join(source, "bin"), { recursive: true });
  writeFileSync(join(source, "SKILL.md"), "hello");
  mkdirSync(join(source, "__pycache__"));
  writeFileSync(join(source, "bin/run"), "run", { mode: 0o755 });
  const skill = { kind: "skills", name: "demo", source };
  const target = join(scope.agents, "skills/demo");

  assert.equal(await install(skill, scope), "installed");
  assert.ok(lstatSync(join(target, "bin/run")).mode & 0o100);
  assert.equal(lstatSync(join(target, "__pycache__"), { throwIfNoEntry: false }), undefined);
  assert.equal(await install(skill, scope), "unchanged");
  writeFileSync(join(target, "SKILL.md"), "local");
  assert.equal(await install(skill, scope), "unchanged");
  assert.equal(readFileSync(join(target, "SKILL.md"), "utf8"), "local");
});

test("prompts install flat and reject symlinks even when dangling", async t => {
  const { root, scope } = fixture(t);
  const source = join(root, "original.md");
  writeFileSync(source, "prompt");
  const prompt = { kind: "prompts", name: "demo", source };
  const dir = join(scope.dir, "prompts");
  const target = join(dir, "demo.md");

  assert.equal(await install(prompt, scope), "installed");
  assert.equal(readFileSync(target, "utf8"), "prompt");
  assert.equal(await install(prompt, scope), "unchanged");
  rmSync(target);
  symlinkSync(join(root, "missing"), target);
  await assert.rejects(install(prompt, scope), /symlink/);
  rmSync(dir, { recursive: true });
  symlinkSync(root, dir);
  await assert.rejects(install(prompt, scope), /symlink/);
});

test("a symlink in a skill aborts without leaving a partial copy", async t => {
  const { root, scope } = fixture(t);
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "npx"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  process.env.PATH = bin + ":" + path;
  const source = join(root, "src");
  mkdirSync(source);
  symlinkSync(root, join(source, "link"));
  await assert.rejects(install({ kind: "skills", name: "bad", source }, scope));
  assert.equal(lstatSync(join(scope.agents, "skills/bad"), { throwIfNoEntry: false }), undefined);
});

test("pi handles package scope and failures", async t => {
  const { root, scope } = fixture(t);
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = root;
  const pi = join(root, "pi");
  const source = "git:github.com/norepfy/demo";
  const pkg = { kind: "packages", name: "demo", source };
  mkdirSync(scope.dir);
  const settings = join(scope.dir, "settings.json");
  writeFileSync(pi, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  await assert.rejects(install(pkg, scope), /did not register/);
  writeFileSync(settings, "{broken");
  await assert.rejects(install(pkg, scope), /Cannot read/);
  const pinned = JSON.stringify({ packages: [{ source: source + "@v1", skills: [] }] });
  writeFileSync(settings, pinned);
  assert.equal(await install(pkg, scope), "skipped: already registered");
  writeFileSync(pi, '#!/bin/sh\necho "$@" > "$0.args"\n');
  await assert.rejects(uninstall(pkg, scope), /still present/);
  assert.equal(readFileSync(pi + ".args", "utf8"), `remove --local --approve ${source}@v1\n`);
  assert.equal(readFileSync(settings, "utf8"), pinned);
  rmSync(settings);
  writeFileSync(pi, `#!/bin/sh
echo "$@" > "$0.args"
echo '{"packages":["${source}"]}' > "${settings}"
`);
  for (const [label, flags] of [["Project", "--local --approve"], ["Global", "--no-approve"]]) {
    assert.equal(await install(pkg, { ...scope, label }), "installed");
    assert.equal(readFileSync(pi + ".args", "utf8"), `install ${flags} ${source}\n`);
    rmSync(pi + ".args");
    assert.equal(await install(pkg, { ...scope, label }), "skipped: already registered");
    assert.equal(lstatSync(pi + ".args", { throwIfNoEntry: false }), undefined);
    await assert.rejects(uninstall(pkg, { ...scope, label }), /still present/);
    assert.equal(readFileSync(pi + ".args", "utf8"), `remove ${flags} ${source}\n`);
    rmSync(settings);
  }
  const url = "https://github.com/norepfy/demo.git";
  writeFileSync(settings, JSON.stringify({ packages: [{ source: url }] }));
  writeFileSync(pi, `#!/bin/sh
echo "$@" > "$0.args"
echo '{}' > "${settings}"
`);
  assert.equal(await uninstall(pkg, scope), "uninstalled");
  assert.equal(readFileSync(pi + ".args", "utf8"), `remove --local --approve ${url}\n`);
  writeFileSync(pi, "#!/bin/sh\necho failed >&2\nexit 1\n");
  await assert.rejects(install(pkg, scope), /failed/);
});
