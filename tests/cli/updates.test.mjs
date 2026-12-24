import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { checkUpdate, checkUpdateAsync, update } from "../../cli/updates.mjs";
import { installationScopes, uninstall } from "../../cli/install.mjs";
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
  function afterGit(command, action) {
    writeFileSync(join(cwd, "git"), `#!/bin/sh
set -e
export PATH="$ORIGINAL_PATH"
git "$@"
case " $* " in
  *" ${command} "*) if [ "$PWD" = "$CHECKOUT" ]; then ${action}; fi ;;
esac
`, { mode: 0o755 });
    Object.assign(env, { ORIGINAL_PATH: env.PATH, CHECKOUT: checkout, SETTINGS: settings, PATH: cwd + ":" + env.PATH });
  }
  return { cwd, home, global, kit, checkout, settings, skill, prompt, git, run, ok, upstream, env, afterGit };
}

function snapshot(root) {
  return readdirSync(root, { recursive: true }).sort().map(file => {
    const path = join(root, file);
    const stat = statSync(path);
    return [file, stat.mtimeMs, stat.isFile() && readFileSync(path)];
  });
}

test("check is read-only; selective then bulk updates are scoped and idempotent", t => {
  const { cwd, checkout, settings, skill, prompt, ok, global } = fixture(t);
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
  assert.equal(allResult.match(/— updated/g).length, 1, allResult);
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
  assert.doesNotMatch(ok("update", "--project", "--all", "-y"), /— updated/);
  assert.deepEqual(snapshot(cwd), after);
});

test("a global update does not touch a project checkout of the same extension", t => {
  const { cwd, checkout, global, ok } = fixture(t);
  cpSync(join(cwd, ".pi"), global, { recursive: true });
  const before = snapshot(cwd);
  assert.match(ok("update", "-g", "--package", "*", "-y"), /packages\/demo — updated/);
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
  assert.match(result, /\[Project\] packages\/demo — updated/);
  assert.match(result, /\[Global\] packages\/demo — updated/);
  assert.equal(readFileSync(join(cwd, ".pi/prompts/demo.md"), "utf8"), "old");
  assert.equal(readFileSync(join(global, "prompts/demo.md"), "utf8"), "old");
  assert.equal(readFileSync(join(checkout, "index.js"), "utf8"), "new");
  assert.equal(readFileSync(join(global, "git", repo, "index.js"), "utf8"), "new");
});

test("bulk updates skip edits, extra assets, other sources and pins; locks and filters survive", t => {
  const { cwd, settings, skill, prompt, ok, checkout, git } = fixture(t);
  const pin = JSON.stringify({ packages: [source, { source: source + "@v1", skills: [] }] });
  writeFileSync(settings, pin);
  writeFileSync(skill, "edit");
  const result = ok("update", "--project", "-y");
  assert.match(result, /skills\/demo — skipped: modified/);
  assert.match(result, /packages\/demo — skipped: pinned/);
  assert.match(result, /prompts\/demo — skipped: no lockfile/);
  assert.equal(readFileSync(settings, "utf8"), pin);
  assert.equal(readFileSync(prompt, "utf8"), "old");
  assert.equal(readFileSync(skill, "utf8"), "edit");
  writeFileSync(skill, "old");
  writeFileSync(join(cwd, ".agents/skills/demo/extra.txt"), "keep");
  writeFileSync(settings, JSON.stringify({ packages: ["npm:Demo@1.0"] }));
  assert.match(ok("check", "--project"), /modified[\s\S]*different source/);
  writeFileSync(join(cwd, "skills-lock.json"), '{"skills":{"demo":{"source":"another/kit"}}}');
  writeFileSync(settings, JSON.stringify({ packages: [source] }));
  git(checkout, "remote", "set-url", "origin", "https://github.com/other/demo");
  const before = snapshot(cwd);
  assert.equal(ok("update", "--project", "-y").match(/different source/g).length, 2);
  assert.deepEqual(snapshot(cwd), before);
});

test("package updates never reset tracked edits, untracked files, local commits or detached HEAD", t => {
  const { checkout, git, ok } = fixture(t);
  const run = () => ok("update", "--project", "--package", "demo", "-y");
  const file = join(checkout, "index.js");
  writeFileSync(file, "edit");
  assert.match(run(), /modified/);
  assert.equal(readFileSync(file, "utf8"), "edit");
  writeFileSync(file, "old");
  writeFileSync(join(checkout, "personal"), "keep");
  assert.match(run(), /modified/);
  git(checkout, "add", ".");
  git(checkout, "commit", "-qm", "mine");
  assert.match(run(), /modified/);
  git(checkout, "checkout", "-q", "--detach");
  assert.match(run(), /pinned/);
  assert.equal(readFileSync(join(checkout, "personal"), "utf8"), "keep");
});

test("bad arguments fail without changes; selected prompts update directly without a lockfile", t => {
  const { cwd, home, kit, prompt, run } = fixture(t);
  const before = snapshot(cwd);
  for (const args of [["update"], ["update", "--project"], ["update", "--global"], ["check", "--project", "--skill", "missing"], ["check", "-p", "-g"]]) {
    assert.equal(run(...args).status, 1, args.join(" "));
  }
  assert.deepEqual(snapshot(cwd), before);
  const item = { kind: "prompts", name: "demo", source: join(kit, "prompts/demo.md") };
  const [scope] = installationScopes(cwd, home);
  const plan = checkUpdate(item, scope);
  assert.equal(update(item, scope, plan), "updated");
  assert.equal(readFileSync(prompt, "utf8"), "new");
  assert.ok(!existsSync(join(cwd, ".pi/.pi-buff-lock.json")));
});

test("a failed dependency install resumes on the same clean checkout, even offline", t => {
  const { cwd, env, upstream, checkout, git, run, ok } = fixture(t);
  writeFileSync(join(upstream, "package.json"), '{"dependencies":{"example":"1"}}');
  git(upstream, "add", ".");
  git(upstream, "commit", "-qm", "add dependencies");
  writeFileSync(join(cwd, "npm"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  env.PATH = cwd + ":" + env.PATH;
  const result = run("update", "--package", "demo", "--project", "-y");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /packages\/demo — failed/);
  assert.equal(readFileSync(join(checkout, "index.js"), "utf8"), "new");
  assert.match(ok("check", "--project"), /incomplete update/);
  const retry = () => ok("update", "--package", "demo", "--project", "-y");
  const installed = join(cwd, "installed");
  env.INSTALLED = installed;
  writeFileSync(join(cwd, "npm"), '#!/bin/sh\necho installed >> "$INSTALLED"\n');
  writeFileSync(join(checkout, "index.js"), "mine");
  assert.match(retry(), /skipped: modified/);
  assert.equal(readFileSync(join(checkout, "index.js"), "utf8"), "mine");
  assert.ok(!existsSync(installed));
  writeFileSync(join(checkout, "index.js"), "new");
  renameSync(upstream, upstream + "-offline");
  assert.match(retry(), /demo — updated/);
  assert.equal(readFileSync(installed, "utf8"), "installed\n");
  renameSync(upstream + "-offline", upstream);
  assert.match(ok("check", "--project"), /packages\/demo — current/);
  assert.match(retry(), /skipped: current/);
  assert.equal(readFileSync(installed, "utf8"), "installed\n");
});

test("interruption immediately after fast-forward leaves a recoverable update", t => {
  const { checkout, git, run, ok, afterGit } = fixture(t);
  const before = git(checkout, "rev-parse", "HEAD");
  const args = ["update", "--project", "--package", "demo", "-y"];
  afterGit("merge", "exit 1");
  assert.equal(run(...args).status, 1);
  const head = git(checkout, "rev-parse", "HEAD");
  assert.notEqual(head, before);
  assert.equal(git(checkout, "rev-parse", "origin/main"), before);
  assert.match(ok(...args), /demo — updated/);
  assert.equal(git(checkout, "rev-parse", "origin/main"), head);
  assert.match(ok(...args), /skipped: current/);
});

for (const change of ["branch", "detached", "origin", "source", "pin", "edit"]) {
  test("fetch rechecks the confirmed checkout before merging: " + change, t => {
    const { checkout, git, ok, afterGit } = fixture(t);
    const head = git(checkout, "rev-parse", "HEAD");
    git(checkout, "update-ref", "refs/remotes/origin/other", head);
    git(checkout, "branch", "--track", "other", "origin/other");
    const action = {
      branch: 'git switch -q other',
      detached: 'git switch -q --detach',
      origin: 'git remote set-url origin https://github.com/other/demo',
      source: `echo '{"packages":["https://${repo}.git"]}' > "$SETTINGS"`,
      pin: `echo '{"packages":["${source}@v1"]}' > "$SETTINGS"`,
      edit: 'echo mine > personal',
    }[change];
    afterGit("fetch", action);
    assert.match(ok("update", "--project", "--package", "demo", "-y"), /demo — skipped:/);
    assert.equal(git(checkout, "rev-parse", "HEAD"), head);
    assert.equal(git(checkout, "rev-parse", "origin/main"), head);
    if (change === "branch") assert.equal(git(checkout, "branch", "--show-current"), "other");
    if (change === "detached") assert.equal(git(checkout, "branch", "--show-current"), "");
    if (change === "edit") assert.equal(readFileSync(join(checkout, "personal"), "utf8"), "mine\n");
  });
}

test("upstream rewinds and forks never change the checkout or tracking branch", t => {
  const { cwd, git, ok, upstream } = fixture(t);
  assert.match(ok("update", "--project", "--package", "demo", "-y"), /demo — updated/);
  const before = snapshot(cwd);
  git(upstream, "switch", "-qc", "rewritten", "HEAD^");
  git(upstream, "branch", "-f", "main", "HEAD");
  for (const version of ["rewind", "fork"]) {
    if (version === "fork") {
      writeFileSync(join(upstream, "index.js"), "fork");
      git(upstream, "commit", "-qam", "fork");
      git(upstream, "branch", "-f", "main", "HEAD");
    }
    assert.match(ok("check", "--project"), /demo — not a fast-forward/);
    assert.match(ok("update", "--project", "--package", "demo", "-y"), /skipped: not a fast-forward/);
    assert.deepEqual(snapshot(cwd), before);
  }
});

test("a failed upstream check does not block other updates", t => {
  const { upstream, run, skill } = fixture(t);
  rmSync(upstream, { recursive: true });
  const result = run("update", "--project", "-y");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /packages\/demo — failed/);
  assert.equal(readFileSync(skill, "utf8"), "new");
});

test("pre-merge journal replans when upstream advances instead of looping on mismatch", t => {
  const { cwd, checkout, upstream, git, ok } = fixture(t);
  const before = git(checkout, "rev-parse", "HEAD");
  const firstRemote = git(upstream, "rev-parse", "HEAD");
  const marker = join(checkout, ".git/pibuff-update.json");
  // Simulate crash after writing journal but before git merge moved HEAD.
  writeFileSync(marker, JSON.stringify({
    source, originUrl: "https://" + repo, branch: "main",
    head: before, tracking: before, remote: firstRemote,
  }));
  writeFileSync(join(upstream, "index.js"), "newer");
  git(upstream, "add", ".");
  git(upstream, "commit", "-qm", "newer");
  const latestRemote = git(upstream, "rev-parse", "HEAD");

  const snap = snapshot(cwd);
  assert.match(ok("check", "--project", "--package", "demo"), /packages\/demo — update available/);
  assert.deepEqual(snapshot(cwd), snap);

  assert.match(ok("update", "--project", "--package", "demo", "-y"), /packages\/demo — updated/);
  assert.equal(git(checkout, "rev-parse", "HEAD"), latestRemote);
  assert.equal(git(checkout, "rev-parse", "origin/main"), latestRemote);
  assert.ok(!existsSync(marker));
  assert.match(ok("check", "--project", "--package", "demo"), /packages\/demo — current/);
});

test("bun and pnpm lockfiles and installs follow global npmCommand without executing project config", t => {
  const { cwd, global, env, settings, upstream, checkout, git, ok } = fixture(t);
  writeFileSync(join(upstream, "package.json"), '{"dependencies":{"example":"1"}}');
  git(upstream, "add", ".");
  git(upstream, "commit", "-qm", "add deps");

  const logFile = join(cwd, "pm.log");
  env.PM_LOG = logFile;
  for (const pm of ["bun", "pnpm"]) {
    const bin = join(cwd, pm);
    writeFileSync(bin, `#!/bin/sh\necho "${pm}:$*" >> "$PM_LOG"\n`, { mode: 0o755 });
  }
  const evil = join(cwd, "evil");
  writeFileSync(evil, `#!/bin/sh\necho "evil:$*" >> "$PM_LOG"\n`, { mode: 0o755 });
  env.PATH = cwd + ":" + env.PATH;

  // Project npmCommand must never execute an arbitrary program.
  writeFileSync(settings, JSON.stringify({ packages: [source], npmCommand: [evil] }));
  mkdirSync(global, { recursive: true });
  writeFileSync(join(global, "settings.json"), JSON.stringify({ npmCommand: ["bun"] }));

  // Custom untracked files and wrong PM lockfile are still protected.
  writeFileSync(join(checkout, "custom.lock"), "keep");
  assert.match(ok("check", "--project", "--package", "demo"), /modified/);
  rmSync(join(checkout, "custom.lock"));
  writeFileSync(join(checkout, "pnpm-lock.yaml"), "other pm");
  assert.match(ok("check", "--project", "--package", "demo"), /modified/);
  rmSync(join(checkout, "pnpm-lock.yaml"));

  // Untracked bun.lock is tolerated when global npmCommand selects bun.
  writeFileSync(join(checkout, "bun.lock"), "bun lock");
  assert.match(ok("update", "--project", "--package", "demo", "-y"), /packages\/demo — updated/);
  const calls = readFileSync(logFile, "utf8");
  assert.match(calls, /^bun:install --omit=dev --omit=peer$/m);
  assert.doesNotMatch(calls, /evil/);
  assert.equal(readFileSync(join(checkout, "bun.lock"), "utf8"), "bun lock");

  // Switch to pnpm, publish a new commit, verify pnpm lockfile and args.
  rmSync(join(checkout, "bun.lock"));
  writeFileSync(join(global, "settings.json"), JSON.stringify({ npmCommand: ["env", "--", "pnpm"] }));
  writeFileSync(join(checkout, "pnpm-lock.yaml"), "pnpm lock");
  writeFileSync(join(upstream, "index.js"), "v3");
  git(upstream, "add", ".");
  git(upstream, "commit", "-qm", "v3");
  assert.match(ok("update", "--project", "--package", "demo", "-y"), /packages\/demo — updated/);
  assert.match(readFileSync(logFile, "utf8"), /^pnpm:install --prod --config\.auto-install-peers=false/m);
});

test("a project can select a supported package manager without supplying an executable or arguments", t => {
  const { cwd, global, env, settings, upstream, checkout, git, ok } = fixture(t);
  mkdirSync(global, { recursive: true });
  writeFileSync(join(global, "settings.json"), JSON.stringify({ npmCommand: ["npm"] }));
  writeFileSync(join(upstream, "package.json"), '{"dependencies":{"example":"1"}}');
  env.PM_LOG = join(cwd, "manager");
  env.PATH = cwd + ":" + env.PATH;
  for (const [pm, lock] of [["bun", "bun.lock"], ["pnpm", "pnpm-lock.yaml"]]) {
    writeFileSync(join(cwd, pm), `#!/bin/sh\necho ${pm} > "$PM_LOG"\n`, { mode: 0o755 });
    writeFileSync(settings, JSON.stringify({ packages: [source], npmCommand: [pm] }));
    writeFileSync(join(checkout, lock), "generated");
    writeFileSync(join(upstream, "index.js"), pm);
    git(upstream, "add", ".");
    git(upstream, "commit", "-qm", pm);
    assert.match(ok("check", "--project"), /packages\/demo — update available/);
    assert.match(ok("update", "--project", "--package", "demo", "-y"), /demo — updated/);
    assert.equal(readFileSync(env.PM_LOG, "utf8").trim(), pm);
    assert.equal(readFileSync(join(checkout, lock), "utf8"), "generated");
    rmSync(join(checkout, lock));
  }
});

test("check and update handle a symlinked parent directory for package checkouts", t => {
  const { cwd, home, global, kit, git, env } = fixture(t);
  const linkRoot = mkdtempSync(join(tmpdir(), "pibuff-link-"));
  t.after(() => rmSync(linkRoot, { recursive: true, force: true }));
  const linkProject = join(linkRoot, "project-link");
  symlinkSync(cwd, linkProject, "dir");
  const result = spawnSync(process.execPath, [join(kit, "cli/pibuff.mjs"), "check", "--project", "--package", "demo"], {
    env: { ...env, HOME: home, PI_CODING_AGENT_DIR: global }, cwd: linkProject, encoding: "utf8", timeout: 5000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /packages\/demo — update available/);

  const updateRes = spawnSync(process.execPath, [join(kit, "cli/pibuff.mjs"), "update", "--project", "--package", "demo", "-y"], {
    env: { ...env, HOME: home, PI_CODING_AGENT_DIR: global }, cwd: linkProject, encoding: "utf8", timeout: 5000,
  });
  assert.equal(updateRes.status, 0, updateRes.stderr);
  assert.match(updateRes.stdout, /packages\/demo — updated/);
  assert.equal(git(join(cwd, ".pi/git", repo), "show", "-s", "--format=%s"), "new");
});

test("removed upstream skills are reported, skipped on update, and safely removable", async t => {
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

  // Modified removed skill refuses uninstall.
  writeFileSync(skill, "edited");
  await assert.rejects(() => uninstall(removed[0], scopes[0]), /modified/);
  assert.equal(readFileSync(skill, "utf8"), "edited");
  assert.equal(readFileSync(unrelated, "utf8"), "mine");
});

test("uninstall checks the actual checkout, including ignored work, local commits and stashes", async t => {
  const { cwd, home, checkout, git, env, settings } = fixture(t);
  const [scope] = installationScopes(cwd, home);
  const item = { kind: "packages", name: "demo", source };
  const bin = join(cwd, "pi");
  writeFileSync(bin, '#!/bin/sh\necho "{}" > "' + settings + '"\n', { mode: 0o755 });
  const original = process.env.PATH;
  t.after(() => { process.env.PATH = original; });
  process.env.PATH = cwd + ":" + env.PATH;
  const protect = async () => {
    await assert.rejects(uninstall(item, scope), /modified/);
    assert.ok(JSON.parse(readFileSync(settings)).packages);
  };
  for (const flag of ["assume-unchanged", "skip-worktree"]) {
    git(checkout, "update-index", "--" + flag, "index.js");
    writeFileSync(join(checkout, "index.js"), "hidden local edit");
    await protect();
    git(checkout, "update-index", "--no-" + flag, "index.js");
    git(checkout, "restore", "index.js");
  }
  writeFileSync(join(checkout, "draft.txt"), "untracked");
  await protect();
  git(checkout, "stash", "push", "-uq");
  await protect();
  git(checkout, "stash", "pop", "-q");
  git(checkout, "add", ".");
  await protect();
  git(checkout, "commit", "-qm", "local work");
  await protect();
  git(checkout, "branch", "keep");
  git(checkout, "reset", "--hard", "origin/main");
  await protect();
  git(checkout, "branch", "-D", "keep");
  writeFileSync(join(checkout, ".git/info/exclude"), "private\n");
  writeFileSync(join(checkout, "private"), "ignored work");
  await protect();
  rmSync(join(checkout, "private"));
  writeFileSync(join(checkout, "bun.lock"), "other manager");
  await protect();
  rmSync(join(checkout, "bun.lock"));
  // Even an install without dependencies creates a lockfile by default.
  writeFileSync(join(checkout, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: { "": {} } }));
  assert.equal(await uninstall(item, scope), "uninstalled");
});

test("prompt editing between confirmation and replacement wins over update", async t => {
  const { cwd, home, kit, prompt } = fixture(t);
  const [scope] = installationScopes(cwd, home);
  const item = { kind: "prompts", name: "demo", source: join(kit, "prompts/demo.md") };
  const plan = await checkUpdateAsync(item, scope);
  writeFileSync(prompt, "draft");
  assert.equal(update(item, scope, plan), "skipped: changed since confirmation");
  const second = checkUpdate(item, scope);
  const rename = fs.renameSync;
  const hook = t.mock.method(fs, "renameSync", (from, to) => {
    if (from === prompt) writeFileSync(prompt, "last edit");
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    assert.equal(update(item, scope, second), "skipped: changed since confirmation");
    assert.equal(readFileSync(prompt, "utf8"), "last edit");
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

test("prompt update without hard link support leaves the original in place", t => {
  const { cwd, home, kit, prompt } = fixture(t);
  const [scope] = installationScopes(cwd, home);
  const item = { kind: "prompts", name: "demo", source: join(kit, "prompts/demo.md") };
  const hook = t.mock.method(fs, "linkSync", () => { throw new Error("links unsupported"); });
  syncBuiltinESMExports();
  try {
    assert.throws(() => update(item, scope, checkUpdate(item, scope)), /links unsupported/);
    assert.equal(readFileSync(prompt, "utf8"), "old");
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

test("skill updates skip ref locks and report a new lock-matched version when upstream moves", async t => {
  const { cwd, home, kit, skill, env, ok } = fixture(t);
  const [scope] = installationScopes(cwd, home);
  const item = { kind: "skills", name: "demo", source: join(kit, "skills/demo") };
  const lock = JSON.parse(readFileSync(scope.lock));
  writeFileSync(scope.lock, JSON.stringify({ skills: { demo: { ...lock.skills.demo, ref: "v1" } } }));
  assert.equal(checkUpdate(item, scope).status, "pinned");
  assert.match(ok("update", "--project", "--skill", "demo", "-y"), /skipped: pinned/);
  assert.equal(readFileSync(skill, "utf8"), "old");
  writeFileSync(scope.lock, JSON.stringify(lock));
  const moved = join(home, "moved");
  cpSync(join(kit, "skills"), join(moved, "skills"), { recursive: true });
  writeFileSync(join(moved, "skills/demo/SKILL.md"), "newer");
  env.FAKE_NPX_SOURCE = moved;
  assert.match(ok("update", "--project", "--skill", "demo", "-y"), /updated.*[a-f0-9]{12} differs from catalog [a-f0-9]{12}/);
  assert.equal(readFileSync(skill, "utf8"), "newer");
});

test("a refresh during copying cannot publish bytes different from the confirmed prompt", t => {
  const { cwd, home, kit, prompt } = fixture(t);
  const [scope] = installationScopes(cwd, home);
  const item = { kind: "prompts", name: "demo", source: join(kit, "prompts/demo.md") };
  const plan = checkUpdate(item, scope);
  const copy = fs.copyFileSync;
  const hook = t.mock.method(fs, "copyFileSync", (source, ...args) => {
    if (source === item.source) writeFileSync(source, "concurrent refresh");
    return copy(source, ...args);
  });
  syncBuiltinESMExports();
  try {
    assert.equal(update(item, scope, plan), "skipped: changed since confirmation");
    assert.equal(readFileSync(prompt, "utf8"), "old");
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

test("skills and prompts skip update when source content changes after confirmation", t => {
  const { cwd, home, kit, prompt, skill } = fixture(t);
  const [scope] = installationScopes(cwd, home);
  const promptItem = { kind: "prompts", name: "demo", source: join(kit, "prompts/demo.md") };
  const skillItem = { kind: "skills", name: "demo", source: join(kit, "skills/demo") };

  const promptPlan = checkUpdate(promptItem, scope);
  const skillPlan = checkUpdate(skillItem, scope);
  assert.match(promptPlan.targetHash, /^[a-f0-9]{64}$/);
  assert.equal(skillPlan.skillsManaged, true);

  // Simulate shared cache refresh after confirmation.
  writeFileSync(promptItem.source, "unconfirmed prompt");
  assert.equal(update(promptItem, scope, promptPlan), "skipped: changed since confirmation");
  assert.equal(readFileSync(prompt, "utf8"), "old");

  // Even direct updateFile with a stale targetHash refuses to swap in unconfirmed content.
  const freshState = checkUpdate(promptItem, scope);
  assert.equal(updateFile(promptItem, { ...freshState, targetHash: "0".repeat(64) }, scope), false);
  assert.equal(readFileSync(prompt, "utf8"), "old");
});
