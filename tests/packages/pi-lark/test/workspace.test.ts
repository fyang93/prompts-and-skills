import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { BotController } from "../../../../packages/pi-lark/src/controller.ts";
import { writePrivateJson } from "../../../../packages/pi-lark/src/storage.ts";
import type { BotConfigV2 } from "../../../../packages/pi-lark/src/types.ts";

const scope = "calendar:calendar.event:read";
const device = {
  verification_uri_complete: "https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=123&user_code=ABC",
  device_code: "private_device", interval: 1, expires_in: 60,
};
const token = { access_token: "private_token", scope, expires_in: 3600 };
const account = (id: string) => ({ code: 0, data: { open_id: id } });
const user = { args: ["calendar", "+agenda"], userScopes: [scope] };

async function fixture(t: TestContext, replies: unknown[] = []) {
  const stateDir = await mkdtemp(join(tmpdir(), "lark-workspace-"));
  const config: BotConfigV2 = {
    version: 2, brand: "feishu", appId: "cli_test", appSecret: "private_secret",
    adminId: "ou_admin", allowlist: ["ou_a", "ou_b"], groups: [], commands: {}, pushTarget: null,
  };
  const save = () => writePrivateJson(join(stateDir, "config.json"), config);
  await save();
  const sent: { chat: string; text: string }[] = [];
  const calls: { url: string; init: RequestInit }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply instanceof Response ? reply : Response.json(reply);
  });
  const controller = new BotController({
    config, stateDir,
    transport: {
      async start() {}, async stop() {}, async tenantToken() { return "private_bot"; },
      async send(chat, text) { sent.push({ chat, text }); return "message"; },
      async startStream() { return { async update() {}, async close() {} }; },
    },
    workers: { async open() { return { async run() {}, async close() {} }; }, async close() {} },
  });
  const env = { ...process.env };
  t.after(async () => {
    await controller.stop();
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    await rm(stateDir, { recursive: true, force: true });
  });
  const personal = join(stateDir, "personal");
  await writeFile(personal, "original");
  Object.assign(process.env, {
    HOME: stateDir, PATH: stateDir + ":" + env.PATH, LARKSUITE_CLI_CONFIG_DIR: personal,
    LARKSUITE_CLI_USER_ACCESS_TOKEN: "ambient", LARKSUITE_CLI_AUTH_PROXY: "ambient",
  });
  // Exercise lazy install and the actual subprocess environment without a network.
  const cli = `#!${process.execPath}
const e = process.env;
if (process.argv.includes("oversize")) { console.log("x".repeat(100000)); }
if (process.argv.includes("confirm")) {
  console.error(JSON.stringify({error:{type:"confirmation_required"}}));
  process.exit(10);
}
if (process.argv.includes("download")) require("node:fs").writeFileSync("report.pdf", "report");
if (process.argv.includes("expired")) {
  console.error("time zone warning");
  console.error(JSON.stringify({error:{type:"authentication",message:"private_token"}},null,2));
  process.exit(1);
}
if (process.argv.includes("partial")) {
  console.error("time zone warning (private detail)");
  console.log(JSON.stringify({ok:false,created:"item1",token:e.LARKSUITE_CLI_TENANT_ACCESS_TOKEN}));
  process.exit(1);
}
if (process.argv.includes("missing")) {
  console.error("time zone warning");
  console.error(JSON.stringify({error:{type:"authorization",missing_scopes:["docs:document","docs:document:read"],message:"private_bot"}},null,2));
  process.exit(1);
}
console.log(JSON.stringify({
  id:e.LARKSUITE_CLI_APP_ID, identity:e.LARKSUITE_CLI_STRICT_MODE,
  bot:e.LARKSUITE_CLI_TENANT_ACCESS_TOKEN, user:e.LARKSUITE_CLI_USER_ACCESS_TOKEN,
  secret:e.LARKSUITE_CLI_APP_SECRET, proxy:e.LARKSUITE_CLI_AUTH_PROXY, config:e.LARKSUITE_CLI_CONFIG_DIR, args:process.argv.slice(2)
}));`;
  await writeFile(join(stateDir, "npm"), `#!${process.execPath}
const fs = require("node:fs");
const root = "./node_modules/@larksuite/cli/";
if (process.env.LARKSUITE_CLI_USER_ACCESS_TOKEN) process.exit(2);
fs.mkdirSync(root + "scripts", {recursive:true});
fs.mkdirSync(root + "bin");
fs.writeFileSync(root + "scripts/run.js", "");
fs.writeFileSync(root + "bin/lark-cli", ${JSON.stringify(cli)}, {mode:0o700});`, { mode: 0o700 });
  await controller.start();
  for (const id of ["ou_a", "ou_b"]) await controller.receive({ id, userId: id, chatId: "dm-" + id, chatType: "p2p", text: "hi" });
  await controller.receive({ id: "group", userId: "ou_a", chatId: "oc_group", chatType: "group", mentionedBot: true, text: "hi" });
  await controller.drain();
  const run = (key: string, senderId: string, command: { args: string[]; userScopes?: string[] }, signal?: AbortSignal) =>
    controller.handleWorkerRequest(key, { action: "workspace", senderId, ...command }, signal);
  return { calls, sent, run, save, config, personal, controller };
}

test("workspace: bot only in groups, isolated native CLI, no inherited login or CLI management", async t => {
  const f = await fixture(t);
  const group = "group:oc_group";
  assert.match((await f.run(group, "ou_a", user)).text, /私聊/);
  assert.equal((await f.run("ou_a", "ou_b", user)).ok, false);
  for (const args of [["im","+messages-send"], ["auth","login"], ["config","show"], ["api","GET","/"], ["docs","--profile=x"], ["docs","--as","user"]])
    assert.equal((await f.run("ou_a", "ou_a", { args })).ok, false);
  const discovery = await f.run("ou_a", "ou_a", { args: ["schema", "drive.quota_details.get"] });
  assert.equal(discovery.ok, true);
  assert.equal(JSON.parse(discovery.text).identity, undefined);
  const args = ["docs", "+fetch", "--doc", "with space; echo ignored"];
  const result = await f.run(group, "ou_a", { args });
  assert.equal(result.ok, true, result.text);
  const { config, ...data } = JSON.parse(result.text);
  assert.deepEqual(data, { identity: "bot", id: "cli_test", bot: "[REDACTED]", args });
  assert.notEqual(config, f.personal);
  assert.equal(await readFile(f.personal, "utf8"), "original");
  assert.equal(f.calls.length, 0);
  const missing = await f.run(group, "ou_a", { args: ["docs", "missing"] });
  assert.match(missing.text, /scope-apply.*cli_test.*docs%3Adocument%3Aread/);
  assert.doesNotMatch(missing.text, /private|%2C|docs%3Adocument(?!%3Aread)/);
  const partial = await f.run(group, "ou_a", { args: ["task", "partial"] });
  assert.equal(partial.ok, false);
  assert.match(partial.text, /部分成功.*\n.*item1/);
  assert.doesNotMatch(partial.text, /private|time zone warning/);
});

test("workspace: default agenda uses the DM user's read-only grant, never an empty bot calendar", async t => {
  const f = await fixture(t, [device, { ...token, scope: "auth:user.id:read " + scope }, account("ou_a")]);
  const agenda = { args: ["calendar", "+agenda"] };
  assert.match((await f.run("group:oc_group", "ou_a", agenda)).text, /私聊/);
  assert.equal((await f.run("ou_a", "ou_a", { args: [...agenda.args, "--help"] })).ok, true);
  const shared = await f.run("group:oc_group", "ou_a", { args: [...agenda.args, "--calendar-id", "shared"] });
  assert.equal(JSON.parse(shared.text).identity, "bot");
  assert.equal(f.calls.length, 0);
  for (const options of [[], ["--calendar-id=primary"], ["--calendar-id", "primary"]]) {
    const result = await f.run("ou_a", "ou_a", {args: [...agenda.args, ...options]});
    assert.equal(result.ok, true, result.text);
    assert.equal(JSON.parse(result.text).identity, "user");
  }
  assert.equal(f.sent.length, 1);
  assert.equal((f.calls[0].init.body as URLSearchParams).get("scope"), scope);
  assert.match((await f.run("ou_a", "ou_a", {args: [...agenda.args, "--as", "user"]})).text, /userScopes/);
});

test("workspace: verified grants survive A→B→A, but server extras do not authorize another task silently", async t => {
  const other = "drive:drive:readonly";
  const both = { ...token, scope: scope + " " + other };
  const f = await fixture(t, [device, both, account("ou_a"), device, both, account("ou_a")]);
  for (const action of [user, { args: ["drive", "files", "list"], userScopes: [other] }, user]) {
    assert.ok((await f.run("ou_a", "ou_a", action)).ok);
  }
  assert.equal(f.sent.length, 2);
  assert.equal(f.calls.length, 6);
});

test("workspace: retry only transient account checks, not token exchange or writes", async t => {
  const f = await fixture(t, [device, token, new TypeError("offline"), new Response("busy", {status:503}), account("ou_a")]);
  const result = await f.run("ou_a", "ou_a", user);
  assert.equal(result.ok, true, result.text);
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.calls.map(c => c.init.method), ["POST", "POST", "GET", "GET", "GET"]);
});

test("workspace: warning before CLI auth error invalidates cached login without echoing secrets", async t => {
  const f = await fixture(t, [device, token, account("ou_a"), device, token, account("ou_a")]);
  const result = await f.run("ou_a", "ou_a", { ...user, args: ["calendar", "expired"] });
  assert.match(result.text, /授权已失效/);
  assert.doesNotMatch(result.text, /private/);
  assert.equal((await f.run("ou_a", "ou_a", user)).ok, true);
  assert.equal(f.sent.length, 2);
});

test("workspace: confirmation and oversized output are distinct from partial writes", async t => {
  const f = await fixture(t);
  for (const args of [["drive", "confirm"], ["drive", "+delete", "--yes"]]) {
    const result = await f.run("ou_a", "ou_a", { args });
    assert.equal(result.ok, false);
    assert.match(result.text, /高风险/);
  }
  const big = await f.run("ou_a", "ou_a", { args: ["schema", "oversize"] });
  assert.equal(big.ok, false);
  assert.match(big.text, /输出过大/);
  assert.doesNotMatch(big.text, /部分成功|xxxxx/);
});

test("workspace: downloads survive cleanup in separate private directories, not the CLI home", async t => {
  const f = await fixture(t);
  const dirs = new Set<string>();
  for (const key of ["ou_a", "ou_b"]) {
    const result = await f.run(key, key, { args: ["drive", "download"] });
    assert.equal(result.ok, true, result.text);
    const [output, dir] = result.text.trim().split("\n下载目录：");
    assert.ok(dir);
    assert.equal(await readFile(join(dir, "report.pdf"), "utf8"), "report");
    assert.notEqual(JSON.parse(output).config, dir);
    dirs.add(dir);
  }
  assert.equal(dirs.size, 2);
});

test("workspace: sends one DM link, polls, resumes with verified user only, never borrows another login", async t => {
  const f = await fixture(t, [device, {error:"authorization_pending"}, token, account("ou_a"), device, token, account("ou_a")]);
  const first = await f.run("ou_a", "ou_a", user);
  assert.equal(first.ok, true, first.text);
  const data = JSON.parse(first.text);
  assert.equal(data.identity, "user");
  assert.equal(data.user, "[REDACTED]");
  assert.equal(data.bot, undefined);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].chat, "dm-ou_a");
  assert.ok(f.sent[0].text.includes("](" + device.verification_uri_complete + ")"));
  assert.doesNotMatch(JSON.stringify([f.sent, first]), /private_/);
  assert.deepEqual(f.calls.map(c => c.url), [
    "https://accounts.feishu.cn/oauth/v1/device_authorization",
    "https://accounts.feishu.cn/oauth/v3/token", "https://accounts.feishu.cn/oauth/v3/token",
    "https://open.feishu.cn/open-apis/authen/v1/user_info",
  ]);
  assert.equal((f.calls[0].init.body as URLSearchParams).get("scope"), scope);
  assert.equal((f.calls[1].init.body as URLSearchParams).get("device_code"), device.device_code);
  assert.equal((await f.run("ou_a", "ou_a", user)).ok, true);
  assert.equal(f.calls.length, 4);
  assert.match((await f.run("ou_b", "ou_b", user)).text, /账号/);
  assert.equal(f.sent[1].chat, "dm-ou_b");
  assert.equal(f.calls.length, 7);
});

test("workspace: /stop in the originating DM cancels authorization before token exchange", async t => {
  const f = await fixture(t, [device, token, account("ou_a")]);
  const pending = f.run("ou_a", "ou_a", user);
  while (!f.sent.length) await new Promise(r => setTimeout(r, 10));
  await f.controller.receive({ id: "stop", userId: "ou_a", chatId: "dm-ou_a", chatType: "p2p", text: "/stop" });
  await f.controller.drain();
  assert.match((await pending).text, /中断/);
  assert.equal(f.calls.length, 1);
});

test("workspace: reject, expiry, interruption and access revocation never resume a command", async t => {
  const f = await fixture(t, [device, {error:"access_denied"}, {...device,expires_in:0}, device, device, token, account("ou_a")]);
  assert.match((await f.run("ou_a", "ou_a", user)).text, /拒绝/);
  assert.match((await f.run("ou_a", "ou_a", user)).text, /过期/);
  const abort = new AbortController();
  const pending = f.run("ou_a", "ou_a", user, abort.signal);
  while (f.sent.length < 2) await new Promise(r => setTimeout(r, 10));
  abort.abort();
  assert.match((await pending).text, /中断/);
  const late = f.run("ou_a", "ou_a", user);
  while (f.sent.length < 3) await new Promise(r => setTimeout(r, 10));
  f.config.allowlist = [];
  await f.save();
  assert.match((await late).text, /权限|中断/);
  assert.equal((await f.run("ou_a", "ou_a", { args: ["docs","--help"] })).ok, false);
});
