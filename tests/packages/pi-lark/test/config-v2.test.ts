import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  loadConfig, prepareState, readConfigSnapshot, readPrivateJson, saveCredentials, updateConfig, writePrivateJson,
} from "../../../../packages/pi-lark/src/storage.ts";

const SECRET = "SYNTHETIC_SECRET_ALPHA_NOT_REAL";
const BETA_SECRET = "SYNTHETIC_SECRET_BETA_NOT_REAL";

function v2(overrides: Record<string, unknown> = {}) {
  const appId = overrides.appId ?? "cli_synthetic_alpha";
  return {
    version: 2, brand: "feishu", domain: "feishu", appId, appSecret: SECRET,
    allowlist: ["ou_alpha000001"],
    pushTarget: { version: 1, appId, chatId: "oc_alpha_group", chatType: "group", setBy: "ou_alpha000001", setAt: "2026-01-02T03:04:05.000Z" },
    commands: { lint: { argv: ["bun", "run", "lint"] } },
    ...overrides,
  };
}

test("unsupported configs fail closed without importing or altering files, even on relink", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-unsupported-"));
  try {
    const stateDir = await prepareState(root, ".pi");
    const credentials = { brand: "feishu" as const, appId: "cli_synthetic_alpha", appSecret: SECRET };
    const files = {
      "config.json": { version: 1, ...credentials },
      "allowlist.json": { appId: credentials.appId, users: ["ou_alice"] },
      "push-target.json": v2().pushTarget,
    };
    for (const [file, data] of Object.entries(files)) await writeFile(join(stateDir, file), JSON.stringify(data));
    for (const operation of [
      () => loadConfig(stateDir), () => readConfigSnapshot(stateDir), () => updateConfig(stateDir, () => assert.fail()),
      () => saveCredentials(stateDir, { ...credentials, appSecret: BETA_SECRET, adminId: "ou_new" }),
    ]) await assert.rejects(operation, (e: Error) => /仅支持 version 2/.test(e.message) && !e.message.includes(SECRET));
    for (const [file, data] of Object.entries(files))
      assert.equal(await readFile(join(stateDir, file), "utf8"), JSON.stringify(data));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("malformed configs are rejected atomically without leaking secrets", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-reject-"));
  try {
    const stateDir = await prepareState(root, ".pi");
    const path = join(stateDir, "config.json");
    for (const [content, expected] of [
      [JSON.stringify(v2({ appId: "" })), /机器人配置无效/],
      [JSON.stringify(v2({ appSecret: "   " })), /机器人配置无效/],
      [`{"version":2,"appSecret":"${SECRET}",bad`, /JSON 格式无效/],
    ] as const) {
      await writeFile(path, content);
      await assert.rejects(updateConfig(stateDir, () => assert.fail()), (error: Error) =>
        !error.message.includes(SECRET) && expected.test(error.message));
      assert.equal(await readFile(path, "utf8"), content);
      assert(!(await readdir(stateDir)).some(name => name.endsWith(".tmp")));
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("symlinked and oversized configs are rejected without following or truncating", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-v2-unsafe-"));
  try {
    const pi = join(root, ".pi");
    const stateDir = join(pi, "lark");
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    const outside = JSON.stringify(v2({ appSecret: "SYNTHETIC_SECRET_SYMLINK_TARGET" }));
    await writeFile(join(pi, "outside.json"), outside);
    await symlink("../outside.json", join(stateDir, "config.json"));
    await assert.rejects(() => loadConfig(stateDir), (error: Error) => !error.message.includes("SYNTHETIC_SECRET_SYMLINK_TARGET"));
    assert.equal(await readFile(join(pi, "outside.json"), "utf8"), outside);
    await rm(join(stateDir, "config.json"));

    const oversized = `{"version":2,"appSecret":"SYNTHETIC_SECRET_OVERSIZED_DO_NOT_LEAK","padding":"${"x".repeat(4_194_305)}"}`;
    await writeFile(join(stateDir, "config.json"), oversized);
    await assert.rejects(() => loadConfig(stateDir), (error: Error) => /私有文件无效或过大/.test(error.message) && !error.message.includes("SYNTHETIC_SECRET_OVERSIZED_DO_NOT_LEAK"));
    assert.equal(await readFile(join(stateDir, "config.json"), "utf8"), oversized);
    assert(!(await lstat(join(stateDir, "config.json"))).isSymbolicLink());
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("v2 is authoritative: stale sidecars never resurrect authorization and no config never creates v2", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-v2-authority-"));
  try {
    const config = v2({ allowlist: [], pushTarget: null, commands: { deploy: { argv: ["bun", "run", "deploy"] } } });
    const stateDir = join(root, ".pi", "lark");
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    await writePrivateJson(join(stateDir, "config.json"), config);
    await writePrivateJson(join(stateDir, "allowlist.json"), { appId: "cli_synthetic_alpha", users: ["ou_legacy000001"] });
    await writePrivateJson(join(stateDir, "push-target.json"), { version: 1, appId: "cli_synthetic_alpha", chatId: "oc_legacy_group", chatType: "group", setBy: "", setAt: "" });
    await writeFile(join(stateDir, "config.json.deadbeef.tmp"), '{"version":2,"partial":');
    assert.deepEqual(await loadConfig(stateDir), config);
    assert.deepEqual(await updateConfig(stateDir, () => {}), config);
    assert(!(await readdir(stateDir)).some((name) => name.endsWith(".tmp")));

    const onlySidecars = join(root, "only-sidecars", ".pi", "lark");
    await mkdir(onlySidecars, { recursive: true, mode: 0o700 });
    await writePrivateJson(join(onlySidecars, "allowlist.json"), { appId: "cli_synthetic_alpha", users: ["ou_legacy000001"] });
    assert.equal(await loadConfig(onlySidecars), undefined);
    await assert.rejects(readPrivateJson(join(onlySidecars, "config.json")), /ENOENT/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("relinking resets authorization while preserving commands", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-v2-appid-"));
  try {
    const stateDir = await prepareState(root, ".pi");
    const linked = await saveCredentials(stateDir, { brand: "lark", appId: "cli_synthetic_alpha", appSecret: SECRET });
    assert.equal(linked.domain, undefined);
    const updated = await updateConfig(stateDir, (config) => { config.commands.lint = { argv: ["bun", "run", "lint"] }; });
    assert.deepEqual(updated.commands, { lint: { argv: ["bun", "run", "lint"] } });
    const relinked = await saveCredentials(stateDir, { brand: "lark", appId: "cli_synthetic_beta", appSecret: BETA_SECRET });
    assert.deepEqual(relinked, {
      version: 2, brand: "lark", appId: "cli_synthetic_beta", appSecret: BETA_SECRET,
      allowlist: [], pushTarget: null, commands: { lint: { argv: ["bun", "run", "lint"] } },
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("QR binding is first-writer-only per app and does not grant the admin twice", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-v2-bind-"));
  try {
    const stateDir = await prepareState(root, ".pi");
    const credentials = { brand: "feishu" as const, appId: "cli_alpha", appSecret: SECRET };
    const unbound = await saveCredentials(stateDir, credentials);
    assert.equal(unbound.adminId, undefined);
    await updateConfig(stateDir, (draft) => {
      draft.groups = ["oc_team"];
      draft.allowlist = ["ou_first", "ou_member"];
    });
    const [first, second] = await Promise.all([
      saveCredentials(stateDir, { ...credentials, adminId: "ou_first" }),
      saveCredentials(stateDir, { ...credentials, adminId: "ou_second" }),
    ]);
    assert.equal(first.adminId, "ou_first");
    assert.deepEqual(second, first);
    await assert.rejects(saveCredentials(stateDir, { ...credentials, adminId: "oc_team" }), /adminId/);
    const rotated = await saveCredentials(stateDir, { ...credentials, appSecret: BETA_SECRET });
    assert.deepEqual(rotated, { ...unbound, appSecret: BETA_SECRET, adminId: "ou_first", groups: ["oc_team"], allowlist: ["ou_member"] });
    await updateConfig(stateDir, draft => { draft.allowlist.push("ou_first"); });
    assert.deepEqual(await loadConfig(stateDir), rotated);

    const other = await saveCredentials(stateDir, { ...credentials, appId: "cli_other" });
    assert.equal(other.adminId, undefined);
    assert.deepEqual(other.groups ?? [], []);
    assert.deepEqual(other.allowlist, []);
    await assert.rejects(saveCredentials(stateDir, { ...credentials, adminId: "oc_team" }), /adminId/);
    assert.deepEqual(await loadConfig(stateDir), other);
    const rebound = await saveCredentials(stateDir, { ...credentials, adminId: "ou_new" });
    assert.equal(rebound.adminId, "ou_new");
    assert.deepEqual(await loadConfig(stateDir), rebound);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("concurrent v2 writers preserve disjoint fields and invalid command updates are atomic", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-v2-writers-"));
  try {
    const stateDir = await prepareState(join(root, "project"), ".pi");
    await writePrivateJson(join(stateDir, "config.json"), v2({
      adminId: "ou_admin", groups: ["oc_granted"],
      commands: { lint: { argv: ["bun", "run", "lint"] }, test: { argv: ["bun", "test"] } },
    }));
    const results = await Promise.allSettled([
      updateConfig(stateDir, draft => { draft.allowlist.push("ou_beta000002"); }),
      updateConfig(stateDir, draft => {
        draft.pushTarget = { version: 1, appId: draft.appId, chatId: "oc_team_group", chatType: "group", setBy: "ou_beta000002", setAt: "2026-01-03T00:00:00.000Z" };
      }),
      updateConfig(stateDir, (config) => { config.commands.build = { argv: ["bun", "run", "build"] }; }),
    ]);
    assert(results.every((result) => result.status === "fulfilled"), results.map((result) => result.status === "rejected" ? String(result.reason) : "ok").join(","));
    const final = await loadConfig(stateDir) as any;
    assert.equal(final.adminId, "ou_admin");
    assert.deepEqual(final.groups, ["oc_granted"]);
    assert.deepEqual(final.allowlist, ["ou_alpha000001", "ou_beta000002"]);
    assert.equal(final.pushTarget.chatId, "oc_team_group");
    assert.deepEqual(final.commands, {
      lint: { argv: ["bun", "run", "lint"] },
      test: { argv: ["bun", "test"] },
      build: { argv: ["bun", "run", "build"] },
    });
    const bytesBefore = await readFile(join(stateDir, "config.json"), "utf8");
    await assert.rejects(() => updateConfig(stateDir, (config) => { config.commands.bad = { argv: [] }; }), (error: Error) => /argv/.test(error.message) && !error.message.includes(SECRET));
    assert.equal(await readFile(join(stateDir, "config.json"), "utf8"), bytesBefore);
    await assert.rejects(() => updateConfig(stateDir, (config) => { config.commands["bad name"] = { argv: ["echo"] }; }), /命令名称无效/);
    assert(!(await readdir(stateDir)).some((name) => name.endsWith(".tmp") || name === ".config.lock"));
    assert.equal((await stat(stateDir)).mode & 0o777, 0o700);
    assert.equal((await stat(join(stateDir, "config.json"))).mode & 0o777, 0o600);
  } finally { await rm(root, { recursive: true, force: true }); }
});
