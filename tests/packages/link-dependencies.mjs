import { lstatSync, realpathSync, statSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";

// Tests live outside packages/, so link the workspace install for Node and TypeScript.
const link = join(import.meta.dirname, "node_modules");
const target = resolve(import.meta.dirname, "../../packages/node_modules");

let expected;
try {
  if (!statSync(target).isDirectory()) throw new Error("not a directory");
  expected = realpathSync(target);
} catch (error) {
  console.error(`Missing dependencies directory ${target}: ${error.message}. Run "npm ci --prefix packages" first.`);
  process.exit(1);
}

let exists = true;
try {
  lstatSync(link);
} catch (error) {
  if (error.code === "ENOENT") exists = false;
  else throw error;
}

if (exists) {
  let actual;
  try {
    actual = realpathSync(link);
  } catch (error) {
    console.error(`Invalid link at ${link}: cannot resolve target (${error.message}). Remove it manually.`);
    process.exit(1);
  }
  if (actual !== expected) {
    console.error(`Refusing to replace ${link}: it resolves to ${actual}, expected ${expected}. Remove it manually.`);
    process.exit(1);
  }
} else {
  symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
}
