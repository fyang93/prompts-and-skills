import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { checkUpdate, update } from "../../cli/updates.mjs";
import { installationScopes } from "../../cli/install.mjs";
import { removedResources, updateFile } from "../../cli/files.mjs";
import { installFakeNpx } from "./fake-npx.mjs";
import { picker } from "../../cli/ui.mjs";

const repo = "github.com/example/demo";
const source = "git:" + repo;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "pibuff-update-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "project");
  const home = join(root, "home");
  const global = join(home, "agent");
  const kit = join(root, "kit");
  const upstream = join(root, "upstream");
  const settings = join(cwd, ".pi/settings.json");
  const checkout = join(cwd, ".pi/git", repo);
  const skill = join(cwd, ".agents/skills/demo/SKILL.md");
  const prompt = join(cwd, ".pi/prompts/demo.md");
  const env = {
    ...process.env, HOME: home, PI_CODING_AGENT_DIR: global, XDG_STATE_HOME: "",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
  };
  const bin = join(root, "bin");
  installFakeNpx(bin, { sourceRoot: kit });
  env.PATH = bin + ":" + env.PATH;
  env.PI_LOG = join(root, "pi.log");
  // Like Pi, update matches both scopes unless the other one is hidden.
  writeFileSync(join(bin, "pi"), `#!/bin/sh
set -e
echo "$@" >> "$PI_LOG"
if [ "$2" = --approve ]; then
  echo "$PI_CODING_AGENT_DIR" > "$PI_LOG.dir"
  cp "$PI_CODING_AGENT_DIR/settings.json" "$PI_LOG.settings"
fi
[ "$1" = update ] || exit 4
if [ -n "$PI_FAIL" ]; then echo "Pi refused" >&2; exit 5; fi
for dir in "$PI_CODING_AGENT_DIR" .pi; do
  if [ "$dir" = .pi ] && [ "$2" = --no-approve ]; then continue; fi
  [ -d "$dir/git/${repo}" ] || continue
  git -C "$dir/git/${repo}" pull --ff-only -q
done
echo "Pi result"
`, { mode: 0o755 });
  env.FAKE_NPX_SOURCE = kit;
  const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf8" }).trim();
  function run(...args) {
    const result = spawnSync(process.execPath, [join(kit, "cli/pibuff.mjs"), ...args], {
      env, cwd, encoding: "utf8", timeout: 5000,
    });
    assert.ifError(result.error);
    return result;
  }
  function ok(...args) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  for (const dir of [cwd, home, upstream, join(kit, "skills/demo"), join(kit, "prompts")]) mkdirSync(dir, { recursive: true });
  cpSync("cli", join(kit, "cli"), { recursive: true });
  symlinkSync(resolve("node_modules"), join(kit, "node_modules"), "dir");
  writeFileSync(join(kit, ".gitmodules"), `[submodule "demo"]
path = packages/demo
url = https://${repo}.git
`);
  git(root, "config", "--global", "user.email", "test@example.com");
  git(root, "config", "--global", "user.name", "Test");
  git(root, "config", "--global", "url." + upstream + ".insteadOf", "https://" + repo);
  git(upstream, "init", "-q", "-b", "main");
  function publish(version) {
    writeFileSync(join(kit, "skills/demo/SKILL.md"), version);
    writeFileSync(join(kit, "prompts/demo.md"), version);
    writeFileSync(join(upstream, "index.js"), version);
    git(upstream, "add", ".");
    git(upstream, "commit", "-qm", version);
  }
  publish("old");
  ok("--project", "--skill", "demo", "--prompt", "*", "-y");
  git(cwd, "clone", "-q", "https://" + repo, checkout);
  writeFileSync(settings, JSON.stringify({ theme: "dark", packages: [{ source, skills: [] }] }));
  publish("new");
  return { cwd, home, global, kit, checkout, settings, skill, prompt, git, run, ok, upstream, env };
}

// Give the CLI a real, local catalog remote, separate from the extension remote.
function cachedFixture(t) {
  const ctx = fixture(t);
  const { kit, env, git, ok } = ctx;
  const root = dirname(kit);
  const catalog = join(root, "catalog");
  env.XDG_CACHE_HOME = join(root, "cache");
  mkdirSync(catalog);
  cpSync(join(kit, "prompts"), join(catalog, "prompts"), { recursive: true });
  git(catalog, "init", "-q", "-b", "main");
  writeFileSync(join(kit, "package.json"), JSON.stringify({ repository: pathToFileURL(catalog).href }));
  function publish(modules) {
    writeFileSync(join(catalog, ".gitmodules"), modules);
    git(catalog, "add", ".");
    git(catalog, "commit", "-qm", "catalog");
  }
  publish(readFileSync(join(kit, ".gitmodules"), "utf8"));
  ok("--help"); // Populate the clean cache.

  env.PROBES = join(root, "probes");
  writeFileSync(join(root, "bin/git"), `#!/bin/sh
set -eu
PATH=\${PATH#*:}
case " $* " in
  *" ls-remote file://"*) role=catalog; peer=package ;;
  *" ls-remote https://"*) role=package; peer=catalog; echo "$*" >> "$PROBES" ;;
  *) exec git "$@" ;;
esac
if [ -n "\${BARRIER:-}" ]; then
  # Neither command can finish until both have started. No speed threshold.
  touch "$PROBES.$role"
  i=0
  until [ -f "$PROBES.$peer" ]; do
    i=$((i+1))
    if [ "$i" -ge 150 ]; then echo timeout >> "$PROBES"; exit 1; fi
    sleep 0.01
  done
fi
case "$*:\${DEMO_MODE:-}" in
  *"https://${repo} "*:fail) echo "demo unavailable" >&2; exit 1 ;;
  *"https://${repo} "*:hang) exec sleep 15 ;;
esac
exec git "$@"
`, { mode: 0o755 });

  function probes() {
    return existsSync(env.PROBES) ? readFileSync(env.PROBES, "utf8").trim().split("\n") : [];
  }
  return { ...ctx, catalog, publish, probes };
}

test("catalog refresh overlaps a single extension lookup shared by scopes with different HEADs", t => {
  const { cwd, global, git, ok, env, probes } = cachedFixture(t);
  cpSync(join(cwd, ".pi"), global, { recursive: true });
  git(join(global, "git", repo), "pull", "--ff-only", "-q");
  env.BARRIER = "1";
  const report = ok("check", "--package", "*");
  assert.match(report, /Project:\npackages\/demo — update available\nGlobal:\npackages\/demo — current/);
  assert.equal(probes().length, 1);
  assert.match(probes()[0], /ls-remote https:\/\/github.com\/example\/demo refs\/heads\/main/);
});

test("different tracking refs on the same remote require separate lookups even when the catalog is offline", t => {
  const { cwd, global, upstream, catalog, git, run, probes } = cachedFixture(t);
  cpSync(join(cwd, ".pi"), global, { recursive: true });
  const other = join(global, "git", repo);
  git(upstream, "branch", "feature/test", "HEAD~1");
  git(other, "fetch", "origin");
  git(other, "branch", "--set-upstream-to=origin/feature/test");
  rmSync(catalog, { recursive: true });
  const result = run("check", "--package", "demo");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /using cached catalog/);
  assert.match(result.stdout, /Project:\npackages\/demo — update available\nGlobal:\npackages\/demo — current/);
  assert.deepEqual(probes().map(line => line.split(" ").at(-1)).sort(), ["refs/heads/feature/test", "refs/heads/main"]);
});

test("speculation respects parameters, scope and failures, including non-interactive update", t => {
  const { env, probes, ok, run } = cachedFixture(t);
  ok("check", "--help");
  ok("check", "-g");
  ok("check", "-p", "--prompt", "*");
  ok("--project", "--package", "demo", "-y");
  assert.equal(run("check", "-p", "-g").status, 1);
  assert.equal(run("update").status, 1);
  assert.deepEqual(probes(), []);

  env.BARRIER = "1";
  env.DEMO_MODE = "fail";
  const result = run("update", "-p", "-y", "--package", "demo");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /demo unavailable/);
  assert.equal(probes().length, 1);
  assert.ok(!existsSync(env.PI_LOG));
});

test("refresh replaces a stale extension source and cancels its hanging lookup", t => {
  const { env, git, settings, checkout, upstream, publish, ok, probes } = cachedFixture(t);
  const other = "github.com/example/replacement";
  git(upstream, "config", "--global", "--add", "url." + upstream + ".insteadOf", "https://" + other);
  cpSync(checkout, join(dirname(checkout), "replacement"), { recursive: true });
  writeFileSync(settings, JSON.stringify({ packages: [source, "git:" + other] }));
  publish(`[submodule "demo"]\npath = packages/demo\nurl = https://${other}.git\n`);
  env.DEMO_MODE = "hang";
  env.BARRIER = "1";
  assert.match(ok("check", "-p", "--package", "demo"), /packages\/demo — update available/);
  assert.equal(probes().length, 2);
  assert.match(probes()[0], /example\/demo /);
  assert.match(probes()[1], /example\/replacement /);
});

test("a removed extension's failed lookup cannot override the refreshed catalog", t => {
  const { env, publish, run, probes } = cachedFixture(t);
  env.DEMO_MODE = "fail";
  env.BARRIER = "1";
  publish("");
  const result = run("check", "--project");
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /packages\/demo|demo unavailable/);
  assert.equal(probes().length, 1);
});

function snapshot(root) {
  return readdirSync(root, { recursive: true }).sort().map(file => {
    const path = join(root, file);
    const stat = statSync(path);
    return [file, stat.mtimeMs, stat.isFile() && readFileSync(path)];
  });
}

test("check is read-only; selective then bulk updates are scoped and idempotent", t => {
  const { cwd, checkout, settings, skill, prompt, ok, global, env } = fixture(t);
  const config = readFileSync(settings, "utf8");
  const before = snapshot(cwd);
  const report = ok("check", "--project");
  for (const kind of ["skills", "prompts", "packages"]) assert.ok(report.includes(kind + "/demo — update available"), report);
  assert.deepEqual(snapshot(cwd), before);
  assert.match(ok("check", "--global"), /No installed/);
  assert.ok(!existsSync(global));
  assert.match(ok("update", "--project", "--skill", "*", "-y"), /skills\/demo — updated/);
  assert.equal(readFileSync(skill, "utf8"), "new");
  assert.equal(readFileSync(prompt, "utf8"), "old");
  const next = ok("check", "--project");
  assert.match(next, /skills\/demo — current/);
  assert.equal(next.match(/update available/g).length, 2);
  const allResult = ok("update", "--project", "--all", "-y");
  assert.match(allResult, /prompts\/demo — skipped: no lockfile \(use update -p --prompt demo -y\)/);
  assert.match(allResult, /packages\/demo — Pi result/);
  assert.doesNotMatch(allResult, /skills\/demo/);
  assert.equal(readFileSync(prompt, "utf8"), "old");
  const result = ok("update", "--project", "--yes");
  assert.match(result, /prompts\/demo — skipped: no lockfile/);
  assert.doesNotMatch(result, /— updated/);
  assert.equal(readFileSync(prompt, "utf8"), "old");
  assert.equal(readFileSync(join(checkout, "index.js"), "utf8"), "new");
  assert.equal(readFileSync(settings, "utf8"), config);
  assert.match(ok("update", "--project", "--prompt", "demo", "--yes"), /prompts\/demo — updated/);
  assert.equal(readFileSync(prompt, "utf8"), "new");
  const after = snapshot(cwd);
  assert.equal(ok("check", "--project").match(/— current/g).length, 3);
  assert.deepEqual(snapshot(cwd), after);
  rmSync(env.PI_LOG);
  env.FAKE_NPX_LOG = join(env.HOME, "npx.log");
  const current = ok("update", "--project", "--all", "-y");
  assert.match(current, /No updates to apply/);
  assert.doesNotMatch(current, /(?:packages|skills|prompts)\/demo/);
  assert.ok(!existsSync(env.PI_LOG));
  const calls = readFileSync(env.FAKE_NPX_LOG, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(calls.map(args => args[args.indexOf("skills") + 1]), ["check"]);
  assert.deepEqual(snapshot(cwd), after);
});

test("a global update does not touch a project checkout of the same extension", t => {
  const { cwd, checkout, global, ok } = fixture(t);
  cpSync(join(cwd, ".pi"), global, { recursive: true });
  const before = snapshot(cwd);
  assert.match(ok("update", "-g", "--package", "*", "-y"), /packages\/demo — Pi result/);
  assert.equal(readFileSync(join(global, "git", repo, "index.js"), "utf8"), "new");
  assert.equal(readFileSync(join(checkout, "index.js"), "utf8"), "old");
  assert.match(ok("check", "-p", "--package", "demo"), /update available/);
  assert.deepEqual(snapshot(cwd), before);
});

test("check and update without scope cover both project and global scopes", t => {
  const { cwd, checkout, global, ok } = fixture(t);
  cpSync(join(cwd, ".pi"), global, { recursive: true });
  const report = ok("check");
  assert.match(report, /^Project:\n[\s\S]*skills\/demo — update available[\s\S]*^Global:\n[\s\S]*packages\/demo — update available/m);
  const result = ok("update", "-y");
  assert.match(result, /\[Project\] skills\/demo — updated/);
  assert.match(result, /prompts\/demo — skipped: no lockfile \(use update -p --prompt demo -y\)/);
  assert.match(result, /prompts\/demo — skipped: no lockfile \(use update -g --prompt demo -y\)/);
  assert.equal(result.match(/prompts\/demo — skipped: no lockfile/g)?.length, 2, result);
  assert.match(result, /\[Project\] packages\/demo — Pi result/);
  assert.match(result, /\[Global\] packages\/demo — Pi result/);
  assert.equal(readFileSync(join(cwd, ".pi/prompts/demo.md"), "utf8"), "old");
  assert.equal(readFileSync(join(global, "prompts/demo.md"), "utf8"), "old");
  assert.equal(readFileSync(join(checkout, "index.js"), "utf8"), "new");
  assert.equal(readFileSync(join(global, "git", repo, "index.js"), "utf8"), "new");
});

test("project Pi update isolates matching global registration; only Pi writes the checkout", t => {
  const { cwd, checkout, global, settings, ok, env } = fixture(t);
  cpSync(join(cwd, ".pi"), global, { recursive: true });
  const before = snapshot(global);
  writeFileSync(settings, JSON.stringify({ packages: [source + "@feature/branch"] }));
  writeFileSync(join(checkout, "personal"), "local");
  assert.match(ok("check", "-p", "--package", "*"), /ref managed by Pi/);
  assert.ok(!existsSync(env.PI_LOG));
  assert.match(ok("update", "-p", "--package", "*", "-y"), /Pi result/);
  assert.equal(readFileSync(env.PI_LOG, "utf8"), `update --approve ${source}@feature/branch\n`);
  assert.deepEqual(snapshot(global), before);
  assert.equal(readFileSync(join(checkout, "index.js"), "utf8"), "new");
  assert.ok(!existsSync(join(checkout, ".git/pibuff-update.json")));
});

test("a project autoload override belongs to Global; do not install another copy", t => {
  const { checkout, settings, global, ok, env } = fixture(t);
  rmSync(checkout, { recursive: true });
  mkdirSync(global);
  writeFileSync(join(global, "settings.json"), JSON.stringify({ packages: [source + "@v1"] }));
  writeFileSync(settings, JSON.stringify({ packages: [{ source, autoload: false, extensions: [] }] }));
  assert.match(ok("check", "-p", "--package", "*"), /managed by Global/);
  assert.match(ok("update", "-p", "--package", "*", "-y"), /skipped: managed by Global/);
  assert.ok(!existsSync(env.PI_LOG));
  assert.ok(!existsSync(checkout));
});

test("project updates retain global Pi settings but isolate registrations and clean up", t => {
  const { global, home, ok, env } = fixture(t);
  mkdirSync(global);
  const config = { npmCommand: ["pnpm"], httpProxy: "http://localhost:9000", packages: [source] };
  const dotfile = join(home, "pi-settings.json");
  writeFileSync(dotfile, JSON.stringify(config));
  symlinkSync(dotfile, join(global, "settings.json"));
  ok("update", "-p", "--package", "*", "-y");
  assert.deepEqual(JSON.parse(readFileSync(env.PI_LOG + ".settings")), { ...config, packages: [] });
  assert.deepEqual(JSON.parse(readFileSync(dotfile)), config);
  assert.ok(!existsSync(readFileSync(env.PI_LOG + ".dir", "utf8").trim()));
});

test("incomplete, detached and missing checkouts remain eligible for Pi repair", t => {
  const { checkout, git, ok, env } = fixture(t);
  const marker = join(checkout, "../.demo.pi-update-incomplete");
  git(checkout, "switch", "--detach", "-q");
  assert.match(ok("check", "-p", "--package", "*"), /unknown upstream/);
  writeFileSync(marker, "");
  assert.match(ok("check", "-p", "--package", "*"), /incomplete update/);
  rmSync(marker);
  rmSync(checkout, { recursive: true });
  assert.match(ok("check", "-p", "--package", "*"), /missing checkout/);
  assert.ok(!existsSync(env.PI_LOG));
  assert.match(ok("update", "-p", "--package", "*", "-y"), /Pi result/);
  assert.equal(readFileSync(env.PI_LOG, "utf8"), `update --approve ${source}\n`);
});

test("skills check and update surface upstream diagnostics, not parser errors", t => {
  const { env, run } = fixture(t);
  const npx = join(dirname(env.PI_LOG), "bin/npx");
  writeFileSync(npx, '#!/bin/sh\necho bad; echo "skills unavailable" >&2; exit 1\n');
  const check = run("check", "-p", "--skill", "demo");
  assert.equal(check.status, 1);
  assert.match(check.stderr, /skills unavailable/);
  writeFileSync(npx, `#!/bin/sh
echo '[{"scope":"project","name":"demo","status":"failed","error":"upstream refused"}]'
exit 1
`);
  const result = run("update", "-p", "--skill", "demo", "-y");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /upstream refused/);
});

test("Pi failures propagate without a fallback writer or blocking other updates", t => {
  const { env, run, skill, checkout } = fixture(t);
  env.PI_FAIL = "1";
  const before = snapshot(checkout);
  const result = run("update", "--project", "-y");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /packages\/demo — failed/);
  assert.match(result.stderr, /Pi refused/);
  assert.ok(!existsSync(readFileSync(env.PI_LOG + ".dir", "utf8").trim()));
  assert.deepEqual(snapshot(checkout), before);
  assert.equal(readFileSync(skill, "utf8"), "new");
});

test("bad arguments fail without changes; selected prompts update directly without a lockfile", async t => {
  const { cwd, home, kit, prompt, run } = fixture(t);
  const before = snapshot(cwd);
  for (const args of [["update"], ["update", "--project"], ["update", "--global"], ["check", "--project", "--skill", "missing"], ["check", "-p", "-g"]]) {
    assert.equal(run(...args).status, 1, args.join(" "));
  }
  assert.deepEqual(snapshot(cwd), before);
  const item = { kind: "prompts", name: "demo", source: join(kit, "prompts/demo.md") };
  const [scope] = installationScopes(cwd, home);
  const plan = await checkUpdate(item, scope);
  assert.equal(await update(item, scope, plan), "updated");
  assert.equal(readFileSync(prompt, "utf8"), "new");
  assert.ok(!existsSync(join(cwd, ".pi/.pi-buff-lock.json")));
});

test("removed upstream skills are reported, skipped on update and shown in the picker", t => {
  const { cwd, home, kit, ok, skill, prompt } = fixture(t);
  // Remove both from kit catalog so they are orphaned in the installation.
  rmSync(join(kit, "skills/demo"), { recursive: true });
  rmSync(join(kit, "prompts/demo.md"));
  // Also add an unrelated prompt; without a prompt lockfile it is never tracked.
  const unrelated = join(cwd, ".pi/prompts/personal.md");
  writeFileSync(unrelated, "mine");
  // Remove package setting so only orphaned items exist.
  writeFileSync(join(cwd, ".pi/settings.json"), "{}");

  const report = ok("check", "--project");
  assert.doesNotMatch(report, /No installed resources/);
  assert.match(report, /skills\/demo — removed upstream/);
  assert.doesNotMatch(report, /prompts\/demo/);
  assert.doesNotMatch(report, /personal/);

  const upd = ok("update", "--project", "-y");
  assert.match(upd, /skills\/demo — skipped: removed upstream/);
  assert.ok(existsSync(skill));
  assert.ok(existsSync(prompt));
  assert.equal(readFileSync(unrelated, "utf8"), "mine");

  const scopes = installationScopes(cwd, home);
  const removed = removedResources([], scopes[0]);
  assert.deepEqual(removed.map(r => `${r.kind}/${r.name}`), ["skills/demo"]);
  const list = picker([], scopes, scopes[0]);
  assert.equal(list.initialValues.length, 1);

  assert.ok(existsSync(skill));
});

test("explicit prompt updates replace local edits without hard links", async t => {
  const { cwd, home, kit, prompt } = fixture(t);
  const [scope] = installationScopes(cwd, home);
  const item = { kind: "prompts", name: "demo", source: join(kit, "prompts/demo.md") };
  const plan = await checkUpdate(item, scope);
  writeFileSync(prompt, "local draft");
  const hook = t.mock.method(fs, "linkSync", () => { throw new Error("links unsupported"); });
  syncBuiltinESMExports();
  try {
    assert.equal(await update(item, scope, plan), "updated");
    assert.equal(readFileSync(prompt, "utf8"), "new");
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

test("skills resolves tracked refs, even when the default branch has different updates", t => {
  const { cwd, home, kit, skill, env, ok } = fixture(t);
  const [scope] = installationScopes(cwd, home);
  const lock = JSON.parse(readFileSync(scope.lock));
  const tracked = join(home, "tracked/skills/demo");
  mkdirSync(tracked, { recursive: true });
  env.FAKE_NPX_SOURCE = join(home, "tracked");
  writeFileSync(join(tracked, "SKILL.md"), "old");
  lock.skills.demo.ref = "v1";
  writeFileSync(scope.lock, JSON.stringify(lock));
  const before = snapshot(cwd);
  assert.match(ok("update", "-p", "--skill", "demo", "-y"), /current/);
  assert.deepEqual(snapshot(cwd), before);

  // The default branch matches the installed version; the selected ref moved.
  writeFileSync(join(kit, "skills/demo/SKILL.md"), "old");
  lock.skills.demo.ref = "feature/demo";
  writeFileSync(scope.lock, JSON.stringify(lock));
  writeFileSync(join(tracked, "SKILL.md"), "branch update");
  assert.match(ok("check", "-p", "--skill", "demo"), /update available/);
  assert.match(ok("update", "-p", "--skill", "demo", "-y"), /skills\/demo — updated/);
  assert.equal(readFileSync(skill, "utf8"), "branch update");
  assert.equal(JSON.parse(readFileSync(scope.lock)).skills.demo.ref, "feature/demo");
  assert.match(ok("check", "-p", "--skill", "demo"), /skills\/demo — current/);
});

test("skills owns the installed version when the catalog snapshot differs", t => {
  const { home, kit, skill, env, ok } = fixture(t);
  const moved = join(home, "moved");
  cpSync(join(kit, "skills"), join(moved, "skills"), { recursive: true });
  writeFileSync(join(moved, "skills/demo/SKILL.md"), "newer");
  env.FAKE_NPX_SOURCE = moved;
  assert.match(ok("update", "-p", "--skill", "demo", "-y"), /skills\/demo — updated$/m);
  assert.equal(readFileSync(skill, "utf8"), "newer");
  assert.match(ok("-g", "--skill", "demo", "-y"), /skills\/demo — installed$/m);
  assert.equal(readFileSync(join(home, ".agents/skills/demo/SKILL.md"), "utf8"), "newer");
});

test("a refresh during copying cannot publish bytes different from the confirmed prompt", async t => {
  const { cwd, home, kit, prompt } = fixture(t);
  const [scope] = installationScopes(cwd, home);
  const item = { kind: "prompts", name: "demo", source: join(kit, "prompts/demo.md") };
  const plan = await checkUpdate(item, scope);
  const copy = fs.copyFileSync;
  const hook = t.mock.method(fs, "copyFileSync", (source, ...args) => {
    if (source === item.source) writeFileSync(source, "concurrent refresh");
    return copy(source, ...args);
  });
  syncBuiltinESMExports();
  try {
    assert.equal(await update(item, scope, plan), "skipped: changed since confirmation");
    assert.equal(readFileSync(prompt, "utf8"), "old");
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

test("prompt updates skip a changed upstream source after confirmation", async t => {
  const { cwd, home, kit, prompt } = fixture(t);
  const [scope] = installationScopes(cwd, home);
  const promptItem = { kind: "prompts", name: "demo", source: join(kit, "prompts/demo.md") };
  const promptPlan = await checkUpdate(promptItem, scope);
  assert.match(promptPlan.targetHash, /^[a-f0-9]{64}$/);

  // Simulate shared cache refresh after confirmation.
  writeFileSync(promptItem.source, "unconfirmed prompt");
  assert.equal(await update(promptItem, scope, promptPlan), "skipped: changed since confirmation");
  assert.equal(readFileSync(prompt, "utf8"), "old");

  // Even direct updateFile with a stale targetHash refuses to swap in unconfirmed content.
  const freshState = await checkUpdate(promptItem, scope);
  assert.equal(updateFile(promptItem, { ...freshState, targetHash: "0".repeat(64) }, scope), false);
  assert.equal(readFileSync(prompt, "utf8"), "old");
});
