import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, stat, readFile, writeFile, symlink, mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireLock, inspectLock, loadConfig, migrateConfig, prepareState, readPrivateJson, resolveStateDir, validateAllowlist, validateConfig, validatePushTarget, writePrivateJson } from "../../../../packages/pi-lark-bot/src/storage.ts";

const config = { version: 1, brand: "feishu", appId: "cli_test", appSecret: "super-secret" };
test("credentials and ignore are project-local with private permissions; no global fallback", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-storage-"));
  try {
    const a = join(root, "a"); const b = join(root, "b");
    const dir = await prepareState(a, ".pi");
    await prepareState(a, ".pi");
    await writePrivateJson(join(dir, "config.json"), config);
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
    assert.equal((await stat(join(dir, "config.json"))).mode & 0o777, 0o600);
    assert.equal(await readFile(join(a, ".pi", ".gitignore"), "utf8"), "/lark/\n");
    assert.equal((await loadConfig(dir))?.appSecret, "super-secret");
    assert.equal(await loadConfig(join(b, ".pi", "lark")), undefined);
    await writeFile(join(dir, "config.json"), '{"secret":"super-secret",bad');
    await assert.rejects(loadConfig(dir), (error: Error) => !error.message.includes("super-secret"));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("concurrent upgrades move credentials, sessions and attachments together, without changing existing ignore rules", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-upgrade-"));
  const parent = join(root, ".pi"), legacy = join(parent, "lark-bot"), dir = join(parent, "lark");
  try {
    await writePrivateJson(join(legacy, "config.json"), config);
    await writePrivateJson(join(legacy, "sessions", "chat.jsonl"), { text: "history" });
    await writePrivateJson(join(legacy, "attachments", "data"), { text: "upload" });
    const before = await stat(legacy);
    await writeFile(join(parent, ".gitignore"), "other/\n/lark-bot/");
    const paths = await Promise.all([resolveStateDir(root, ".pi"), resolveStateDir(root, ".pi")]);
    assert.deepEqual(paths, [dir, dir]);
    assert.equal(await prepareState(root, ".pi"), dir);
    assert.equal((await stat(dir)).ino, before.ino);
    await assert.rejects(stat(legacy), /ENOENT/);
    assert.deepEqual(await inspectLock(dir), { state: "none" });
    assert.deepEqual(await loadConfig(dir), config);
    assert.deepEqual(await readPrivateJson(join(dir, "sessions", "chat.jsonl")), { text: "history" });
    assert.deepEqual(await readPrivateJson(join(dir, "attachments", "data")), { text: "upload" });
    assert.equal(await readFile(join(parent, ".gitignore"), "utf8"), "other/\n/lark-bot/\n/lark/\n");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("migration waits for live config writers but a dead writer does not strand legacy state", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-migrate-writer-"));
  const legacy = join(root, ".pi/lark-bot"), dir = join(root, ".pi/lark");
  const lock = join(legacy, ".config.lock");
  try {
    await writePrivateJson(join(legacy, "config.json"), config);
    await mkdir(lock, { mode: 0o700 });
    await writeFile(join(lock, "owner"), `${process.pid} writer`);
    await assert.rejects(resolveStateDir(root, ".pi"), /正在更新/);
    assert.deepEqual(await inspectLock(legacy), { state: "none" });
    assert.deepEqual(await loadConfig(legacy), config);
    await assert.rejects(stat(dir), /ENOENT/);
    await writeFile(join(lock, "owner"), "2147483647 dead-writer");
    assert.equal(await resolveStateDir(root, ".pi"), dir);
    assert.equal((await migrateConfig(dir))?.appId, config.appId);
    await assert.rejects(stat(join(dir, ".config.lock")), /ENOENT/);
    await assert.rejects(stat(legacy), /ENOENT/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("migration never replaces an existing directory or moves a live owner or symlink", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-no-overwrite-"));
  const legacy = join(root, ".pi/lark-bot"), dir = join(root, ".pi/lark");
  try {
    await writePrivateJson(join(legacy, "config.json"), config);
    const unlock = await acquireLock(legacy);
    await assert.rejects(resolveStateDir(root, ".pi"), /旧版.*监听/);
    assert.equal((await inspectLock(legacy)).state, "running");
    await unlock();
    await assert.rejects(stat(dir), /ENOENT/);
    await mkdir(dir);
    await assert.rejects(prepareState(root, ".pi"), /同时存在/);
    await writePrivateJson(join(dir, "config.json"), { ...config, appId: "cli_other" });
    await assert.rejects(resolveStateDir(root, ".pi"), /同时存在/);
    assert.equal((await loadConfig(dir))?.appId, "cli_other");
    assert.deepEqual(await loadConfig(legacy), config);
    await rm(dir, { recursive: true });
    await symlink(legacy, dir);
    await assert.rejects(resolveStateDir(root, ".pi"), /同时存在/);
    await rm(dir);
    await rm(legacy, { recursive: true });
    await symlink(root, legacy);
    await assert.rejects(resolveStateDir(root, ".pi"), /不安全/);
    await assert.rejects(stat(dir), /ENOENT/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("refuses symlinked auth files and config directories", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-storage-"));
  try {
    await mkdir(join(root, "actual")); await symlink(join(root, "actual"), join(root, ".pi"));
    await assert.rejects(prepareState(root, ".pi"), /符号链接/);
    const path = join(root, "actual", "config.json");
    await writeFile(path, JSON.stringify(config));
    await symlink(path, join(root, "linked.json"));
    await assert.rejects(readPrivateJson(join(root, "linked.json")));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("exclusive lock prevents duplicate project listeners and releases idempotently", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-storage-"));
  try {
    assert.deepEqual(await inspectLock(root), { state: "none" });
    const unlock = await acquireLock(root);
    assert.deepEqual(await inspectLock(root), { state: "running", pid: process.pid });
    await assert.rejects(acquireLock(root), /正在运行或身份未确认/);
    await unlock(); await unlock();
    assert.deepEqual(await inspectLock(root), { state: "none" });
    const unlock2 = await acquireLock(root); await unlock2();
    const lockPath = join(root, "controller.lock");
    await writePrivateJson(lockPath, { pid: 0 });
    await assert.rejects(acquireLock(root), /身份未确认/);
    assert.deepEqual(await readPrivateJson(lockPath), { pid: 0 });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("dead owner is recovered once; unresponsive socket is never reclaimed", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-storage-owner-"));
  const lockPath = join(root, "controller.lock");
  const socketDir = join(root, "fake");
  const socketPath = join(socketDir, "push.sock");
  const peers = new Set<import("node:net").Socket>();
  const server = createServer((socket) => {
    peers.add(socket); socket.on("close", () => peers.delete(socket)); socket.on("error", () => {});
  });
  try {
    await writePrivateJson(lockPath, { pid: 2147483647, token: "old" });
    assert.equal((await inspectLock(root)).state, "stale");
    const [a, b] = await Promise.allSettled([acquireLock(root), acquireLock(root)]);
    const owners = [a, b].filter((value): value is PromiseFulfilledResult<Awaited<ReturnType<typeof acquireLock>>> => value.status === "fulfilled");
    assert.equal(owners.length, 1, "two simultaneous recovery attempts cannot own the lock");
    await owners[0]!.value();
    await writePrivateJson(lockPath, { pid: 2147483647, token: "old" });
    await mkdir(socketDir, { mode: 0o700 });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    await chmod(socketPath, 0o600);
    await writePrivateJson(join(root, "push-endpoint.json"),
      { cwd: root, appId: "cli_test", token: "secret", ownerToken: "old", socket: socketPath });
    assert.equal((await inspectLock(root)).state, "invalid", "unresponsive socket must fail closed");
    await assert.rejects(acquireLock(root), /身份未确认/);
    assert.deepEqual(await readPrivateJson(lockPath), { pid: 2147483647, token: "old" });
  } finally {
    for (const peer of peers) peer.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test("config rejects malformed secrets and unsupported brands", () => {
  assert.throws(() => validateConfig({ ...config, brand: "https://evil.test" }));
  assert.throws(() => validateConfig({ ...config, appSecret: "" }));
  assert.deepEqual(validateConfig(config), config);
});

test("v2 validates separate user and group grants without requiring new fields on old configs", () => {
  const old = { ...config, version: 2, allowlist: ["ou_alice"], commands: {}, pushTarget: null };
  assert.deepEqual(validateConfig(old), old);
  assert.deepEqual(validateConfig({ ...old, adminId: "ou_admin", allowlist: ["ou_admin", "ou_alice"],
    groups: ["oc_z", "oc_a", "oc_z"] }), { ...old, adminId: "ou_admin", groups: ["oc_a", "oc_z"] });
  for (const adminId of [null, 7, "", "ou_", "oc_team", "ou_foo bar", "ou_" + "x".repeat(256)]) {
    assert.throws(() => validateConfig({ ...old, adminId }), /adminId/);
  }
  for (const groups of [null, "oc_team", [7], ["oc_"], ["oc_a", "ou_admin"], ["oc_../team"], ["oc_" + "x".repeat(256)]]) {
    assert.throws(() => validateConfig({ ...old, groups }), /groups/);
  }
});

test("push target and allowlist files reject malformed content", () => {
  assert.throws(() => validatePushTarget({ version: 1, appId: "cli_test", chatId: "oc_team" }), /push-target.json 格式无效/);
  assert.throws(() => validatePushTarget({ version: 1, appId: "cli_test", chatId: "../escape", chatType: "group" }), /push-target.json 格式无效/);
  assert.throws(() => validatePushTarget({ version: 2, appId: "cli_test", chatId: "oc_team", chatType: "group" }), /push-target.json 格式无效/);
  assert.deepEqual(
    validatePushTarget({ version: 1, appId: "cli_test", chatId: "oc_team", chatType: "group", extra: "dropped" }),
    { version: 1, appId: "cli_test", chatId: "oc_team", chatType: "group", setBy: "", setAt: "" });
  assert.throws(() => validateAllowlist({ appId: "cli_test", users: ["ou_a", 7] }), /allowlist.json 格式无效/);
  assert.throws(() => validateAllowlist({ appId: "cli_test" }), /allowlist.json 格式无效/);
  assert.deepEqual(validateAllowlist({ appId: "cli_test", users: ["ou_a"] }), { appId: "cli_test", users: ["ou_a"] });
});
