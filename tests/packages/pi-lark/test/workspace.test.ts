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
  const cards: { chat: string; id: string; card: any }[] = [];
  const updates = new Map<string, string>();
  const journal = join(stateDir, "deletes");
  const titleFile = join(stateDir, "title");
  await writeFile(journal, "");
  await writeFile(titleFile, "权限测试文档");
  const deletes = () => readFile(journal, "utf8");
  const nextCard = async (index = 0) => {
    for (let attempt = 0; !cards[index] && attempt < 400; attempt++) await new Promise(r => setTimeout(r, 10));
    const card = cards[index];
    assert.ok(card, "expected confirmation card");
    const buttons = card.card.body.elements.filter((element: any) => element.tag === "button");
    assert.equal(buttons.length, 2);
    return { ...card, confirm: buttons[0].behaviors[0].value, cancel: buttons[1].behaviors[0].value };
  };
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
      async sendCard(chat, card) {
        const id = "card-" + cards.length;
        cards.push({ chat, id, card }); return id;
      },
      async updateCard(id, card) { updates.set(id, JSON.stringify(card)); },
      async startStream() { return { async update() {}, async close() {} }; },
    },
    workers: { async open() { return { async run() {}, async close() {} }; }, async close() {}, async reset() {} },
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
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "drive" && args[1] === "metas" && args[2] === "batch_query") {
  const doc = JSON.parse(args[args.indexOf("--data") + 1]).request_docs[0];
  if (doc.doc_token === "wrong") doc.doc_token = "different";
  console.log(JSON.stringify({ok:true,data:{metas:[{...doc,title:fs.readFileSync(${JSON.stringify(titleFile)}, "utf8")}]}}));
  process.exit(0);
}
if (args[0] === "drive" && args[1] === "+delete" && !args.includes("--dry-run")) {
  fs.appendFileSync(${JSON.stringify(journal)}, JSON.stringify({args,identity:e.LARKSUITE_CLI_STRICT_MODE})+"\\n");
  const file_token = args[args.indexOf("--file-token")+1];
  console.log(JSON.stringify({ok:true,data:{deleted:file_token!=="async",file_token,type:args[args.indexOf("--type")+1]}}));
  process.exit(0);
}
if (args[0] === "base" && args[1] === "+record-delete" || args.slice(0,3).join(".")==="calendar.events.delete") {
  if (args[0] === "base" && !args.includes("--yes")) {
    console.error(JSON.stringify({error:{type:"confirmation",subtype:"confirmation_required",risk:"high-risk-write",action:"base +record-delete"}}));
    process.exit(10);
  }
  fs.appendFileSync(${JSON.stringify(journal)}, JSON.stringify(args)+"\\n");
  if (args.includes("uncertain")) process.exit(1);
  console.log(JSON.stringify({ok:true}));
  process.exit(0);
}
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
  return { calls, sent, run, save, config, personal, controller, cards, nextCard, updates, deletes, titleFile };
}

test("extension authorization requires the admin DM and a fresh matching card, never group or allowlist access", { timeout: 6000 }, async t => {
  const { controller, nextCard, cards, sent } = await fixture(t);
  const admin = "ou_admin", chat = "dm-admin";
  await controller.receive({ id: "admin", userId: admin, chatId: chat, chatType: "p2p", text: "hi" });
  await controller.drain();
  const run = (key: string, senderId: string, chatId: string, preview?: string) =>
    controller.handleWorkerRequest(key, { action: "admin-dm", senderId, chatId, preview });
  assert.equal((await run("ou_a", "ou_a", "dm-ou_a")).ok, false);
  assert.equal((await run("group:oc_group", admin, "oc_group", "secret")).ok, false);
  assert.equal((await run(admin, admin, "switched", "secret")).ok, false);
  assert.equal((await run(admin, admin, chat)).ok, true);
  assert.equal(cards.length, 0);
  const deliver = (chatId: string) => controller.handleWorkerRequest(admin,
    { action: "admin-dm", senderId: admin, chatId, replyText: "delayed result" });
  assert.equal((await deliver("wrong")).ok, false);
  assert.equal((await deliver(chat)).ok, true);
  assert.deepEqual(sent.filter(m => m.text === "delayed result"), [{ chat, text: "delayed result" }]);
  assert.equal(cards.length, 0);
  const send = () => run(admin, admin, chat, "ask → Alice#12345678\nstatus?");
  const first = send();
  const a = await nextCard();
  const click = controller.handleCardAction.bind(controller);
  assert.equal(a.chat, chat);
  assert.match(JSON.stringify(a.card), /status\?/);
  await click(a.id, chat, "ou_a", a.confirm);
  await click(a.id, "oc_group", admin, a.confirm);
  await click(a.id, chat, admin, a.cancel);
  assert.equal((await first).ok, false);
  const second = send();
  const b = await nextCard(1);
  await click(a.id, chat, admin, a.confirm);
  await click(b.id, chat, admin, b.confirm);
  assert.equal((await second).ok, true);
  const pending = send();
  const c = await nextCard(2);
  await controller.receive({ id: "stop", userId: admin, chatId: chat, chatType: "p2p", text: "/stop" });
  await click(c.id, chat, admin, c.confirm);
  assert.equal((await pending).ok, false);
});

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

const removeDoc = (id = "docxABC") => ({ args: ["drive", "+delete", "--file-token", id, "--type", "docx"] });

test("workspace: Luna's --yes and broad scope cannot skip a sender-bound one-shot personal delete", async t => {
  const scopes = "space:document:delete drive:drive.metadata:readonly";
  const f = await fixture(t, [device, { ...token, scope: scopes }, account("ou_a")]);
  const command = { args: [...removeDoc().args, "--yes", "--format", "json"], userScopes: ["drive:drive"] };
  const result = f.run("ou_a", "ou_a", command);
  const card = await f.nextCard();
  assert.equal((f.calls[0].init.body as URLSearchParams).get("scope"), scopes);
  assert.equal(card.chat, "dm-ou_a");
  assert.match(JSON.stringify(card.card), /权限测试文档.*docxABC.*个人账号/);
  assert.doesNotMatch(JSON.stringify(card.card), /private_|drive:drive|--yes/);
  assert.deepEqual(Object.keys(card.confirm).sort(), ["action", "approval"]);
  const click = f.controller.handleCardAction.bind(f.controller);
  await click(card.id, card.chat, "ou_admin", card.confirm);
  await click(card.id, card.chat, undefined, card.confirm);
  await click(card.id, "oc_group", "ou_a", card.confirm);
  await click("other-message", card.chat, "ou_a", card.confirm);
  await click(card.id, card.chat, "ou_a", { ...card.confirm, approval: "forged" });
  assert.equal(await f.deletes(), "");
  command.args[3] = "swapped";
  const approve = () => click(card.id, card.chat, "ou_a", { ...card.confirm, target: "swapped" });
  await Promise.all([approve(), approve()]);
  assert.equal((await result).ok, true);
  await approve();
  assert.deepEqual(JSON.parse(await f.deletes()), { args: [...removeDoc().args, "--yes"], identity: "user" });
  assert.match(f.updates.get(card.id)!, /已删除/);
  assert.doesNotMatch(f.updates.get(card.id)!, /button/);
});

test("workspace: two group deletions have distinct approvals; others cannot approve or cancel", async t => {
  const f = await fixture(t);
  const run = (file: string) => f.run("group:oc_group", "ou_a", removeDoc(file));
  const first = run("one"), a = await f.nextCard();
  const second = run("async"), b = await f.nextCard(1);
  assert.match(JSON.stringify(a.card), /机器人/);
  const click = f.controller.handleCardAction.bind(f.controller);
  await click(a.id, a.chat, "ou_b", a.confirm);
  await click(b.id, b.chat, "ou_admin", b.cancel);
  await click(a.id, a.chat, "ou_a", b.confirm);
  await click(a.id, a.chat, "ou_a", a.cancel);
  assert.match((await first).text, /已取消/);
  await click(a.id, a.chat, "ou_a", a.confirm);
  assert.equal(await f.deletes(), "");
  await click(b.id, b.chat, "ou_a", b.confirm);
  assert.equal((await second).ok, true);
  assert.match(f.updates.get(b.id)!, /尚未确认完成/);
  assert.deepEqual(JSON.parse(await f.deletes()), { args: [...removeDoc("async").args, "--yes"], identity: "bot" });
});

test("workspace: structured CLI challenge and raw calendar delete each require one matching confirmation", async t => {
  const f = await fixture(t);
  const args = ["base", "+record-delete", "--base-token", "abc", "--table-id", "table", "--record-id", "rec_1"];
  const pending = f.run("group:oc_group", "ou_a", { args });
  const card = await f.nextCard();
  assert.match(JSON.stringify(card.card), /rec_1/);
  args[7] = "other";
  await f.controller.handleCardAction(card.id, card.chat, "ou_b", card.confirm);
  assert.equal(await f.deletes(), "");
  await f.controller.handleCardAction(card.id, card.chat, "ou_a", card.confirm);
  await f.controller.handleCardAction(card.id, card.chat, "ou_a", card.confirm);
  assert.ok((await pending).ok);
  const first = await f.deletes();
  assert.deepEqual(JSON.parse(first), [...args.slice(0,7), "rec_1", "--yes"]);
  const calendar = ["calendar","events","delete","--calendar-id","c","--event-id","ev_1"];
  for (const invalid of [
    [...calendar, "--dry-run", "--dry-run=false"],
    ["calendar", "--params", "{}", "events", "delete"],
    ["calendar", "events", "delete", "--event-id", "--dry-run"],
  ]) assert.equal((await f.run("ou_a", "ou_a", { args: invalid })).ok, false);
  const event = f.run("ou_a","ou_a",{args:calendar});
  const eventCard = await f.nextCard(1);
  assert.equal(await f.deletes(), first);
  await f.controller.handleCardAction(eventCard.id,eventCard.chat,"ou_a",eventCard.confirm);
  assert.ok((await event).ok);
  assert.deepEqual(JSON.parse((await f.deletes()).slice(first.length)),calendar);
  const unknown = f.run("ou_a","ou_a",{args:[...args.slice(0,7),"uncertain"]});
  const last = await f.nextCard(2);
  await f.controller.handleCardAction(last.id,last.chat,"ou_a",last.confirm);
  assert.match((await unknown).text,/可能已执行.*勿重复/);
});

test("workspace: no indirect, sensitive, misleading or oversized command in an approval", async t => {
  const f = await fixture(t);
  for (const value of ["@data.json", "--data=@data", "private_bot", "private_secret", "a\u202eb", "refresh_token=abc", "a".repeat(3000)]) {
    const result = await f.run("ou_a","ou_a",{args:["base","+record-delete","--record-id", value]});
    assert.equal(result.ok, false);
  }
  assert.equal(f.cards.length,0);
  const folder = f.run("ou_a","ou_a",{args:["drive","+delete","--file-token=folder","--type=folder"]});
  const card = await f.nextCard();
  assert.match(JSON.stringify(card.card),/整个文件夹及其内容/);
  await f.controller.handleCardAction(card.id,card.chat,"ou_a",card.cancel);
  assert.equal((await folder).ok,false);
  assert.equal(await f.deletes(),"");
});

test("workspace: invalid targets and changes after the prompt fail closed", async t => {
  const f = await fixture(t);
  for (const args of [
    removeDoc("wrong").args, removeDoc("@file").args, [...removeDoc().args, "--file-token=hidden"],
    [...removeDoc().args, "--type=folder"], ["drive", "+delete", "--file-token=shortcut", "--type=shortcut"],
    [...removeDoc().args, "--jq", "."], ["drive", "files", "delete", "--yes"], ["task", "delete", "--yes"],
  ]) assert.equal((await f.run("ou_a", "ou_a", { args })).ok, false);
  assert.equal(f.cards.length, 0);
  const pending = f.run("ou_a", "ou_a", removeDoc());
  const card = await f.nextCard();
  await writeFile(f.titleFile, "different");
  await f.controller.handleCardAction(card.id, card.chat, "ou_a", card.confirm);
  assert.match((await pending).text, /变化/);
  assert.equal(await f.deletes(), "");
});

for (const reason of ["timeout", "stop", "new", "revoke", "disconnect", "shutdown"]) {
  test("workspace: stale delete approval rejected after " + reason, { timeout: 6000 }, async t => {
    const f = await fixture(t);
    const abort = new AbortController();
    const pending = f.run("ou_a", "ou_a", removeDoc(), abort.signal);
    const card = await f.nextCard();
    if (reason === "timeout") {
      const future = Date.now() + 121_000;
      t.mock.method(Date, "now", () => future);
    } else if (reason === "revoke") {
      f.config.allowlist = []; await f.save();
    } else if (reason === "disconnect") abort.abort();
    else if (reason === "shutdown") await f.controller.stop();
    else {
      await f.controller.receive({ id: reason, userId: "ou_a", chatId: card.chat, chatType: "p2p", text: "/" + reason });
      await f.controller.drain();
    }
    await f.controller.handleCardAction(card.id, card.chat, "ou_a", card.confirm);
    const result = await pending;
    assert.equal(result.ok, false);
    if (reason === "timeout") assert.match(result.text, /超时/);
    assert.doesNotMatch(f.updates.get(card.id)!, /button/);
    assert.equal(await f.deletes(), "");
  });
}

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
