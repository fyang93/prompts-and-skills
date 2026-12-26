import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { discoverResources } from "../../cli/catalog.mjs";
import { installFakeNpx } from "./fake-npx.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "pibuff-cli-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "project");
  const bin = join(root, "bin");
  const home = join(root, "home");
  const global = join(root, "agent");
  const project = join(cwd, ".pi");
  mkdirSync(cwd, { recursive: true });
  const upstream = join(root, "upstream");
  for (const name of ["alpha", "beta", "gamma"]) {
    mkdirSync(join(upstream, "skills", name), { recursive: true });
    writeFileSync(join(upstream, "skills", name, "SKILL.md"), name);
  }
  mkdirSync(join(upstream, "prompts/nested"), { recursive: true });
  writeFileSync(join(upstream, "prompts/nested/sample.md"), "sample");
  writeFileSync(join(upstream, "prompts/other.md"), "other");
  writeFileSync(join(upstream, ".gitmodules"), '[submodule "demo"]\npath = packages/demo\nurl = https://github.com/example/demo.git\n');
  const git = (...args) => execFileSync("git", args, { cwd: upstream });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "catalog");
  installFakeNpx(bin, { sourceRoot: upstream });
  function run(...args) {
    const result = spawnSync(process.execPath, [resolve("cli/pibuff.mjs"), ...args], {
      cwd, encoding: "utf8", timeout: 5000,
      env: {
        ...process.env, HOME: home, XDG_STATE_HOME: "", XDG_CACHE_HOME: join(root, "cache"),
        PATH: bin + ":" + cwd + ":" + process.env.PATH, PI_CODING_AGENT_DIR: global,
        GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: "file",
        GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "url." + pathToFileURL(upstream).href + ".insteadOf",
        GIT_CONFIG_VALUE_0: "https://github.com/norepfy/pi-buff.git",
      },
    });
    assert.ifError(result.error);
    return result;
  }
  return { cwd, home, global, project, run, resources: discoverResources(upstream) };
}

test("non-interactive selectors combine categories, accept multiple names and deduplicate", t => {
  const { cwd, home, project, global, run, resources } = fixture(t);
  const result = run("--skill", "gamma", "alpha", "--prompt", "*", "--skill", "gamma", "--global", "--yes");
  assert.equal(result.status, 0, result.stderr);
  const entries = readdirSync(join(home, ".agents/skills"), { withFileTypes: true });
  assert.deepEqual(entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort(), ["alpha", "gamma"]);
  assert.ok(!existsSync(join(global, "skills")));
  assert.ok(!existsSync(join(cwd, ".agents")));
  const prompts = resources.filter(r => r.kind === "prompts").map(r => r.name + ".md");
  assert.deepEqual(readdirSync(join(global, "prompts")).filter(file => file.endsWith(".md")).sort(), prompts.sort());
  assert.equal(result.stdout.match(/skills\/gamma/g).length, 1);
  assert.ok(!existsSync(project));
});

test("--all installs the complete catalog in project scope without prompting", t => {
  const { cwd, project, global, run, resources } = fixture(t);
  writeFileSync(join(cwd, "pi"), `#!/bin/sh
[ "$1 $2 $3" = "install --local --approve" ] || exit 1
echo "$4" >> sources
echo '{"packages":["'"$4"'"]}' > .pi/settings.json
`, { mode: 0o755 });
  const result = run("--all", "--project", "-y");
  assert.equal(result.status, 0, result.stderr);
  for (const { kind, name } of resources) assert.ok(result.stdout.includes(kind + "/" + name + " — installed"));
  assert.ok(existsSync(join(project, "prompts/sample.md")));
  assert.ok(existsSync(join(cwd, ".agents/skills/beta/SKILL.md")));
  assert.ok(!existsSync(join(project, "skills")));
  assert.deepEqual(readFileSync(join(cwd, "sources"), "utf8").trim().split("\n"),
    resources.filter(r => r.kind === "packages").map(r => r.source));
  assert.ok(!existsSync(global));
});

test("repeat installs keep user edits, skip exact copies and still install new items", t => {
  const { run, cwd } = fixture(t);
  const args = ["--skill", "beta", "gamma", "--project", "-y"];
  assert.equal(run(...args).status, 0);
  const skill = join(cwd, ".agents/skills/gamma/SKILL.md");
  writeFileSync(skill, "personal edit");
  const result = run(...args, "--skill", "alpha");
  assert.equal(result.status, 0);
  assert.match(result.stdout, /beta — unchanged/);
  assert.match(result.stdout, /alpha — installed/);
  assert.match(result.stdout, /gamma — unchanged/);
  assert.equal(readFileSync(skill, "utf8"), "personal edit");
  assert.deepEqual(readdirSync(cwd).sort(), [".agents", "skills-lock.json"]);
  assert.ok(!existsSync(join(cwd, ".pi/.pi-buff-lock.json")));
  assert.ok(!readdirSync(join(cwd, ".agents/skills")).some(name => name.startsWith(".pibuff-")));
});

test("invalid or incomplete arguments fail before writing, help is safe", t => {
  const { cwd, run } = fixture(t);
  for (const args of [
    [], ["--global", "-y"], ["--all", "-y"], ["--all", "--project"],
    ["--all", "--global", "--project", "-y"], ["--skill", "--project", "-y"],
    ["--prompt", "sample", "--skill", "missing", "--project", "-y"],
    ["--skill", "gamma", "--all", "--project", "-y"], ["--unknown"],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 1, args.join(" "));
    assert.ok(result.stderr.trim());
  }
  assert.match(run("--help").stdout, /--skill.*gamma/);
  assert.deepEqual(readdirSync(cwd), []);
});
