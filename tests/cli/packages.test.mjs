import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkCheckout, packageStatus } from "../../cli/packages.mjs";

const item = { kind: "packages", name: "pi-wake", source: "git:github.com/norepfy/pi-wake" };

test("equivalent Git URLs register the same repository", () => {
  for (const source of [
    item.source,
    "https://github.com/Norepfy/pi-wake.git/",
    "git:git@github.com:norepfy/pi-wake.git",
    "ssh://git@github.com/norepfy/pi-wake",
  ]) {
    assert.equal(packageStatus(item, ["npm:pi-wake", source]), "registered", source);
  }
});

test("a pin takes precedence over other entries", () => {
  for (const source of [
    item.source + "@v1",
    "git:https://github.com/norepfy/pi-wake.git@feature/test",
    "git@github.com:norepfy/pi-wake@abc123",
  ]) {
    assert.equal(packageStatus(item, [item.source, source]), "pinned", source);
  }
});

test("same name alone signals a different source", () => {
  for (const source of [
    "git:github.com/other/pi-wake.git@v1",
    "https://notgithub.com/norepfy/pi-wake",
    "npm:pi-wake@1.0.0", "npm:@scope/pi-wake",
    "../packages/pi-wake/", "C:\\packages\\pi-wake",
  ]) {
    assert.equal(packageStatus(item, [source]), "different source", source);
  }
});

test("Pi removal protects checkout edits, untracked files, local commits and mismatched origins", t => {
  const dir = mkdtempSync(join(tmpdir(), "pibuff-checkout-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = join(dir, "git/github.com/norepfy/pi-wake");
  mkdirSync(cwd, { recursive: true });
  const git = (...args) => execFileSync("git", [
    "-c", "user.name=test", "-c", "user.email=test@example.org", "-c", "commit.gpgSign=false", ...args,
  ], { cwd });
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", "https://github.com/norepfy/pi-wake.git");
  const file = join(cwd, "index.ts");
  writeFileSync(file, "original");
  git("add", ".");
  git("commit", "-qm", "original");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const check = () => checkCheckout({ dir }, item.source);
  assert.doesNotThrow(check);
  writeFileSync(join(cwd, "notes"), "local");
  assert.throws(check, /local changes/);
  rmSync(join(cwd, "notes"));
  writeFileSync(file, "edited");
  assert.throws(check, /local changes/);
  git("commit", "-qam", "local only");
  assert.throws(check, /local changes/);
  git("remote", "set-url", "origin", "https://github.com/other/pi-wake.git");
  assert.throws(check, /Different source/);
});

test("ignore partial names, parent directories and unrelated refs", () => {
  assert.equal(packageStatus(item, []), "new");
  assert.equal(packageStatus(item, [
    item.source + "-extra@v1", "npm:other-pi-wake", "../pi-wake/subdir",
    "git:github.com/norepfy/other@feature/pi-wake",
  ]), "new");
});
