import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { preProcessFile } from "typescript";
import register from "../src/index.ts";
import { operations, validate } from "../chrome/protocol.js";

test("Pi advertises the worker contract; invalid writes fail before dispatch", () => {
  const tools = [];
  register({ registerTool: tool => tools.push(tool) });
  const schema = tools.find(tool => tool.name === "browse").parameters;
  assert.deepEqual(schema.properties.op.enum, Object.keys(operations));
  const valid = { session: "s", tab: "t", ref: "r1", value: "v", match: "m" };
  for (const [op, rule] of Object.entries(operations)) {
    assert.equal(validate({ ...valid, op }), rule.kind);
    for (const name of rule.requires) {
      assert.ok(Object.hasOwn(schema.properties, name));
      assert.throws(() => validate({ ...valid, op, [name]: undefined }));
    }
  }
  assert.equal(schema.properties.active.type, "boolean");
  assert.equal(validate({ ...valid, op: "open", active: true }), "open");
  assert.throws(() => validate({ ...valid, op: "open", active: "false" }));
  assert.throws(() => validate({ ...valid, op: "see", active: true }));
  assert.equal(validate({ ...valid, op: "fill", value: "" }), "write");
  assert.throws(() => validate({ ...valid, op: "press", value: "" }));
  assert.throws(() => validate({ ...valid, op: "toString" }));
});

test("Chrome loads browser modules only, native transport stays independent of Pi and the DOM", () => {
  for (const dir of ["chrome", "native"]) {
    const base = new URL("../" + dir + "/", import.meta.url);
    for (const file of readdirSync(base).filter(f => /\.m?js$/.test(f) && !f.endsWith(".test.mjs"))) {
      const code = readFileSync(new URL(file, base), "utf8");
      for (const { fileName } of preProcessFile(code, true, true).importedFiles) {
        if (dir === "native" && fileName.startsWith("node:")) continue;
        assert.ok(fileName.startsWith("./") && new URL(fileName, base).href.startsWith(base.href),
          `${dir}/${file} imports ${fileName}`);
      }
    }
  }
});
