import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import test from "node:test";

// Pi's Git installer clones the repository, not just the npm files.
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const packages = join(import.meta.dirname, "../../packages");

test("English and Chinese READMEs link to each other and use tracked local images", () => {
  const root = join(packages, "..");
  const files = new Set(git(root, "ls-files", "--recurse-submodules").split("\n"));
  for (const path of files) {
    if (!/(^|\/)README(?:\.zh)?\.md$/.test(path)) continue;
    const dir = posix.dirname(path);
    const other = path.endsWith(".zh.md") ? "README.md" : "README.zh.md";
    const doc = readFileSync(join(root, path), "utf8");
    assert.ok(files.has(posix.join(dir, other)), path + " has no " + other);
    assert.ok(doc.includes(`href="${other}"`) || doc.includes(`](${other})`), path + " must link to " + other);
    for (const [, src] of doc.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/gi)) {
      if (!src.includes(":")) assert.ok(files.has(posix.join(dir, src)), path + ": missing " + src);
    }
  }
});

for (const entry of git(packages, "ls-files", "--stage").split("\n")) {
  if (!entry.startsWith("160000 ")) continue;
  const name = entry.split("\t")[1];
  test(name + " only tracks files needed for distribution", () => {
    const dir = join(packages, name);
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    assert.deepEqual(Object.keys(pkg.devDependencies ?? {}), []);
    const allowed = new Set([...pkg.files, ".gitattributes", ".gitignore", "LICENSE", "README.md",
      "README.zh.md", "CHANGELOG.md", "package.json", "package-lock.json"]);
    const tracked = git(dir, "ls-files").split("\n").filter(path => existsSync(join(dir, path)));
    const extra = tracked.filter(path => !allowed.has(path.split("/")[0]) ||
      /\.(?:test|spec)\.[cm]?[jt]s$/.test(path));
    assert.deepEqual(extra, [], "Move development files to tests/packages/" + name + ": " + extra.join(", "));
  });
}
