import assert from "node:assert/strict";
import test from "node:test";
import { packageInfo } from "../../cli/packages.mjs";

const packageStatus = (item, sources) => packageInfo(item, sources).status;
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

test("refs match the same extension; duplicate registrations are ambiguous", () => {
  for (const source of [
    item.source + "@v1",
    "git:https://github.com/norepfy/pi-wake.git@feature/test",
    "git@github.com:norepfy/pi-wake@abc123",
  ]) {
    assert.equal(packageStatus(item, [source]), "registered", source);
    assert.equal(packageStatus(item, [item.source, source]), "unknown", source);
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

test("the npm edition conflicts with Git but is never managed as a checkout", () => {
  for (const spec of ["npm:pi-buff-wake", { source: "npm:pi-buff-wake@0.3.3" }]) {
    assert.deepEqual(packageInfo(item, [spec]), { status: "different source", registeredSource: undefined, managed: undefined });
    assert.equal(packageStatus(item, [spec, item.source]), "registered");
  }
  for (const spec of ["npm:pi-buff-wake-extra", "npm:@other/pi-buff-wake", "npm:pi-buff-awake"]) {
    assert.equal(packageStatus(item, [spec]), "new");
  }
});

test("ignore partial names, parent directories and unrelated refs", () => {
  assert.equal(packageStatus(item, []), "new");
  assert.equal(packageStatus(item, [
    item.source + "-extra@v1", "npm:other-pi-wake", "../pi-wake/subdir",
    "git:github.com/norepfy/other@feature/pi-wake",
  ]), "new");
});
