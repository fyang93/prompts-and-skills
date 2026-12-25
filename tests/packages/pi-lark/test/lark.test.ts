import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import * as ActualLark from "@larksuiteoapi/node-sdk";
import { LarkTransport, type LarkSdk } from "../../../../packages/pi-lark/src/lark.ts";
import { ApprovalCards } from "../../../../packages/pi-lark/src/approval.ts";
import { BotController } from "../../../../packages/pi-lark/src/controller.ts";
import { readConfigSnapshot, validateConfig, writePrivateJson } from "../../../../packages/pi-lark/src/storage.ts";
import type { BotConfigV1, BotConfigV2, IncomingMessage } from "../../../../packages/pi-lark/src/types.ts";

const config: BotConfigV1 = { version: 1, brand: "lark", appId: "cli_123", appSecret: "secret" };

function fakeSdk() {
  let handler: ((event: unknown) => Promise<void>) | undefined;
  let action: ((event: unknown) => Promise<void>) | undefined;
  let clientOptions: any;
  const calls: { create: any[]; reply: any[]; patch: any[]; get: any[]; resource: any[]; uploads: any[]; start: number; close: any[]; http: any[] } = {
    create: [], reply: [], patch: [], get: [], resource: [], uploads: [], start: 0, close: [], http: [],
  };
  let callbacks: Record<string, (() => void) | undefined> = {};
  let started!: () => void;
  const startEvent = new Promise<void>((resolve) => { started = resolve; });
  const api: any = {
    create: async (payload: unknown) => { calls.create.push(payload); return { code: 0, data: { message_id: "out-1" } }; },
    reply: async (payload: unknown) => { calls.reply.push(payload); return { code: 0, data: { message_id: "out-2" } }; },
    patch: async (payload: unknown) => { calls.patch.push(payload); return { code: 0, data: {} }; },
    get: async (payload: unknown) => { calls.get.push(payload); return { code: 0, data: { items: [] } }; },
  };
  const messageResource = {
    get: async (payload: unknown) => { calls.resource.push(payload); return { headers: {}, getReadableStream: () => Readable.from([]) }; },
  };
  const file = { create: async (payload: unknown) => { calls.uploads.push(payload); return { file_key: "uploaded-file-key" }; } };
  const cardkit = {
    card: { create: async (_: any) => ({ code: 0, data: { card_id: "card1" } }), settings: async (_: any) => ({ code: 0 }) },
    cardElement: { content: async (_: any) => ({ code: 0 }) },
  };
  class Client {
    cardkit = { v1: cardkit };
    constructor(options: any) { clientOptions = options; }
    im = { v1: { message: api, messageResource, file } };
    async request(payload: any) { assert.equal(payload.url, "/open-apis/bot/v3/info"); return { code: 0, bot: { open_id: "ou_bot" } }; }
  }
  class EventDispatcher { constructor(_options?: any) {} register(handles: any) { handler = handles["im.message.receive_v1"]; action = handles["card.action.trigger"]; } }
  class WSClient {
    constructor(options: any) { callbacks = options; }
    async start(_options: any) { calls.start++; started(); }
    close(options?: any) { calls.close.push(options); }
  }
  const defaultHttpInstance = {
    request: async (options: any) => { calls.http.push(options); return {}; },
    post: async (url: string, data: any, options: any) => { calls.http.push({ url, data, ...options }); return {}; },
  };
  return {
    sdk: { Client, EventDispatcher, WSClient, defaultHttpInstance, Domain: { Feishu: "feishu", Lark: "lark" } } as unknown as LarkSdk,
    calls, api, cardkit, messageResource, file, clientOptions: () => clientOptions, emit: async (event: unknown) => handler?.(event),
    action: async (event: unknown) => action?.(event),
    ready: async () => { await startEvent; callbacks.onReady?.(); }, error: () => callbacks.onError?.(),
    reconnecting: () => callbacks.onReconnecting?.(), reconnected: () => callbacks.onReconnected?.(),
  };
}

test("approval uses card.action.trigger operator, message and chat, not IDs in the button", { timeout: 3000 }, async () => {
  const fake = fakeSdk(), transport = new LarkTransport(config, undefined, fake.sdk);
  const approvals = new ApprovalCards();
  transport.setCardActionHandler(async (...args) => { approvals.handle(...args); });
  let executions = 0;
  const result = approvals.run(transport, { chat: "oc_1", sender: "ou_one", title: "确认删除", button: "确认", details: "File" },
    new AbortController().signal, async () => { executions++; return { status: "已删除", text: "done" }; });
  await new Promise(resolve => setImmediate(resolve));
  const sent = JSON.parse(fake.calls.create[0].data.content);
  const value = sent.body.elements.find((el: any) => el.type === "danger").behaviors[0].value;
  const click = (id: string) => fake.action({ operator: { open_id: id },
    context: { open_message_id: "out-1", open_chat_id: "oc_1" }, action: { value: { ...value, operatorId: "ou_one" } } });
  await click("ou_other");
  assert.equal(executions, 0);
  await click("ou_one");
  assert.equal(await result, "done");
  assert.equal(executions, 1);
  assert.match(fake.calls.patch[0].data.content, /已删除/);
});

test("unanswered approval expires without a click and removes buttons", async t => {
  const fake = fakeSdk(), transport = new LarkTransport(config, undefined, fake.sdk);
  const approvals = new ApprovalCards();
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const result = approvals.run(transport, { chat: "oc_1", sender: "ou_one", title: "确认", button: "确认", details: "File" },
    new AbortController().signal, async () => assert.fail("expired operation executed"));
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(120_001);
  await assert.rejects(result, /超时/);
  assert.match(fake.calls.patch[0].data.content, /超时/);
  assert.doesNotMatch(fake.calls.patch[0].data.content, /button/);
});

test("native reply uses one entity and ordered full snapshots through explicit close", async () => {
  const fake = fakeSdk(), calls: any[] = [];
  fake.cardkit.card.create = async p => {
    calls.push(JSON.parse(p.data.data));
    return { code: 0, data: { card_id: "card1" } };
  };
  fake.cardkit.card.settings = fake.cardkit.cardElement.content = async p => { calls.push(p); return { code: 0 }; };
  const stream = await new LarkTransport(config, undefined, fake.sdk).startStream("oc_1", "working");
  await stream.update("a"); await stream.update("ab"); await stream.close();
  assert.equal(calls[0].config.streaming_mode, true);
  assert.equal(calls[0].body.elements[0].element_id, calls[1].path.element_id);
  assert.deepEqual(JSON.parse(fake.calls.create[0].data.content), { type: "card", data: { card_id: "card1" } });
  assert.deepEqual(calls.slice(1).map(p => [p.path.card_id, p.data.sequence, p.data.content]),
    [["card1", 1, "a"], ["card1", 2, "ab"], ["card1", 3, undefined]]);
  assert.equal(JSON.parse(calls[3].data.settings).config.streaming_mode, false);
  assert.equal(fake.calls.patch.length, 0);
});

test("a long tool pause reactivates the stream before the next snapshot", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const fake = fakeSdk(), order: unknown[] = [];
  fake.cardkit.card.settings = async p => { order.push(JSON.parse(p.data.settings).config.streaming_mode); return { code: 0 }; };
  fake.cardkit.cardElement.content = async p => { order.push(p.data.content); return { code: 0 }; };
  const stream = await new LarkTransport(config, undefined, fake.sdk).startStream("chat", "busy");
  t.mock.timers.tick(11 * 60_000);
  await stream.update("final"); await stream.close();
  assert.deepEqual(order, [true, "final", false]);
});

test("fallback only before sending a card, never after an uncertain send", async () => {
  const fake = fakeSdk();
  const transport = new LarkTransport(config, undefined, fake.sdk);
  fake.api.create = async () => { fake.calls.create.push({}); return { code: 230001 }; };
  await assert.rejects(transport.startStream("chat", "busy"));
  assert.equal(fake.calls.create.length, 1);
  const legacy = fakeSdk();
  legacy.cardkit.card.create = async () => ({ code: 99991672, data: { card_id: "" } });
  const stream = await new LarkTransport(config, undefined, legacy.sdk).startStream("chat", "busy");
  await stream.update("final"); await stream.close();
  assert.equal(legacy.calls.create.length, 1);
  assert.equal(legacy.calls.patch.length, 1);
});

test("HTTP permission denial is cached, silent except one notice and recovers on grant", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const fake = fakeSdk();
  let attempts = 0, notices = 0, errors = 0;
  fake.cardkit.card.create = async () => {
    if (++attempts === 1) throw { response: { status: 400, data: { code: 99991672 } } };
    return { code: 0, data: { card_id: "granted" } };
  };
  const transport = new LarkTransport(config, () => errors++, fake.sdk, undefined, undefined, () => notices++);
  for (let i = 0; i < 2; i++) await (await transport.startStream("chat", "busy")).update("ok");
  assert.equal(attempts, 1); assert.equal(errors, 0); assert.equal(notices, 1);
  assert.equal(fake.calls.patch.length, 2);
  t.mock.timers.tick(61_000);
  await (await transport.startStream("chat", "busy")).close();
  assert.equal(attempts, 2);
  assert.equal(JSON.parse(fake.calls.create[2].data.content).data.card_id, "granted");
});

test("settings retries rate limits with the original sequence and UUID", async () => {
  const fake = fakeSdk(), calls: any[] = [];
  fake.cardkit.card.settings = async p => {
    calls.push(p.data);
    return { code: calls.length === 1 ? 230020 : 0 };
  };
  await (await new LarkTransport(config, undefined, fake.sdk).startStream("chat", "busy")).close();
  assert.equal(calls.length, 2); assert.deepEqual(calls[0], calls[1]);
});

const textEvent = { sender: { sender_type: "user", sender_id: { open_id: "ou_1" } }, message: {
  message_id: "om_1", chat_id: "oc_1", chat_type: "p2p", message_type: "text", content: '{"text":"hello"}',
} };

test("uploads and sends user-selected local files as native file messages", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-send-file-"));
  const outside = `${root}-outside.txt`;
  await mkdir(join(root, "out"), { recursive: true });
  await writeFile(join(root, "out", "report.xlsx"), Buffer.from("workbook"));
  const fake = fakeSdk();
  const transport = new LarkTransport(config, undefined, fake.sdk, undefined, root);
  try {
    assert.equal(await transport.sendFile("oc_1", `sandbox:${join(root, "out", "report.xlsx")}`), "out-1");
    assert.deepEqual(fake.calls.uploads[0].data, {
      file_type: "xls", file_name: "report.xlsx", file: Buffer.from("workbook"),
    });
    assert.equal(fake.calls.create[0].data.msg_type, "file");
    let checks = 0;
    await assert.rejects(transport.sendFile("oc_1", "out/report.xlsx", undefined, async () => {
      if (++checks === 2) throw Error("revoked after upload");
    }), /revoked after upload/);
    assert.equal(fake.calls.create.length, 1, "no file message after revocation");
    assert.deepEqual(JSON.parse(fake.calls.create[0].data.content), { file_key: "uploaded-file-key" });
    await writeFile(outside, "user selected this file");
    assert.equal(await transport.sendFile("oc_1", outside), "out-1", "files outside the project are allowed when explicitly selected");
  } finally { await rm(root, { recursive: true, force: true }); await rm(outside, { force: true }); }
});

test("waits for readiness, filters messages, handles reconnect, and force-closes", async () => {
  const fake = fakeSdk();
  const transport = new LarkTransport(config, undefined, fake.sdk);
  const received: any[] = [];
  const starting = transport.start(async (message) => { received.push(message); });
  assert.equal(transport.state, "starting");
  await fake.ready();
  await starting;
  assert.equal(fake.clientOptions().domain, "https://open.larksuite.com");
  assert.equal(transport.state, "connected");
  fake.reconnecting();
  assert.equal(transport.state, "reconnecting");
  fake.reconnected();
  assert.equal(transport.state, "connected");
  await fake.emit(textEvent);
  await fake.emit({ ...textEvent, sender: { sender_type: "bot", sender_id: { open_id: "ou_2" } } });
  await fake.emit({ ...textEvent, message: { ...textEvent.message, content: "not json" } });
  await fake.emit({ ...textEvent, message: { ...textEvent.message, chat_type: "group" } });
  assert.deepEqual(received, [
    { id: "om_1", userId: "ou_1", chatId: "oc_1", text: "hello", managementText: "hello" },
    // Unreadable content in a direct chat is still addressed to the bot.
    { id: "om_1", userId: "ou_1", chatId: "oc_1", text: "(unparsable)", unsupported: "content" },
  ], "only a group message with no bot mention is dropped outright");
  await transport.stop();
  assert.deepEqual(fake.calls.close, [{ force: true }]);
  assert.equal(transport.state, "stopped");
});

test("groups require a real bot mention; an addressed but empty prompt is answered, not ignored", async () => {
  const fake = fakeSdk(); const transport = new LarkTransport(config, undefined, fake.sdk);
  const received: any[] = [];
  const starting = transport.start(async (message) => { received.push(message); });
  await fake.ready(); await starting;
  try {
    const event = { ...textEvent, message: { ...textEvent.message, chat_type: "group",
      content: JSON.stringify({ text: "@_user_1 hello" }), mentions: [{ key: "@_user_1", id: { open_id: "ou_bot" } }] } };
    await fake.emit(event);
    await fake.emit({ ...event, message: { ...event.message, mentions: [] } });
    await fake.emit({ ...event, message: { ...event.message, content: JSON.stringify({ text: "@_all 授权本群" }),
      mentions: [{ key: "@_all", id: { open_id: "all" } }] } });
    await fake.emit({ ...event, message: { ...event.message, mentions: [{ key: "@_user_1", id: { open_id: "ou_other" } }] } });
    await fake.emit({ ...event, message: { ...event.message, content: JSON.stringify({ text: "@_user_1" }) } });
    assert.deepEqual(received, [
      { id: "om_1", userId: "ou_1", chatId: "oc_1", text: "hello", managementText: "hello", chatType: "group", mentionedBot: true },
      // A bare mention reaches the controller so it can say what is missing.
      { id: "om_1", userId: "ou_1", chatId: "oc_1", text: "(empty)", unsupported: "empty_text", chatType: "group", mentionedBot: true },
    ]);
  } finally { await transport.stop(); }
});

const bot = { key: "@_user_1", id: { open_id: "ou_bot" }, mentioned_type: "bot" };
const alice = { key: "@_user_10", id: { open_id: "ou_alice" }, mentioned_type: "user" };
const bob = { key: "@_user_2", id: { open_id: "ou_bob" } };

test("real event shape: admin instructions go to storage, only authorized conversation reaches Pi", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "lark-admin-"));
  const cfg: BotConfigV2 = { ...config, version: 2, adminId: "ou_owner",
    allowlist: [], pushTarget: null, commands: {} };
  await writePrivateJson(join(stateDir, "config.json"), cfg);
  const fake = fakeSdk();
  const inputs: string[] = [], errors: unknown[] = [];
  const controller = new BotController({ config: cfg, stateDir,
    transport: new LarkTransport(cfg, undefined, fake.sdk), onError: e => errors.push(e),
    workers: { async open(key) {
      return { async run(text, _emit, _signal, sender) { inputs.push([key, sender?.userId, text].join("|")); }, async close() {} };
    }, async close() {} },
  });
  const guide = await readFile(new URL("../../../../packages/pi-lark/SETUP.md", import.meta.url), "utf8");
  const example = guide.match(/`(\{"status":.*?\})`/)?.[1];
  assert(example);
  const parsed = validateConfig({ ...cfg, commands: JSON.parse(example) });
  assert(parsed.version === 2);
  assert.deepEqual(parsed.commands.status.argv, ["git", "status", "--short"]);
  const samples = [...guide.matchAll(/「([^」]+)」/g)].map(m => m[1]!);
  assert.equal(samples.length, 5);
  const [grant, revoke, personal, push, clear] = samples;
  let seq = 0;
  async function send(user: string, text: string, group = true) {
    await fake.emit({ sender: { sender_type: "user", sender_id: { open_id: user } },
      message: { message_id: "om_" + ++seq, chat_id: group ? "oc_team" : "oc_private",
        chat_type: group ? "group" : "p2p", message_type: "text",
        mentions: group ? (text.includes("@张三") ? [bot, alice] : [bot]) : [],
        content: JSON.stringify({ text: (group ? bot.key + " " : "") + text.replace("@张三", alice.key) }) } });
    await controller.drain();
  }
  const current = async () => (await readConfigSnapshot(stateDir))!.config;
  try {
    const starting = controller.start(); await fake.ready(); await starting;
    await send("ou_alice", grant);
    await send("ou_owner", grant);
    await send("ou_alice", "work");
    await send("ou_alice", "private", false);
    await send("ou_alice", push);
    assert.equal((await current()).pushTarget, null);
    await send("ou_owner", push);
    assert.equal((await current()).pushTarget?.chatId, "oc_team");
    await send("ou_owner", clear);
    await send("ou_owner", revoke);
    await send("ou_alice", "after revoke");
    await send("ou_owner", personal);
    await send("ou_alice", "hello", false);
    assert.deepEqual(inputs, ["group:oc_team|ou_alice|work", "ou_alice|ou_alice|hello"]);
    assert.deepEqual((await current()).groups, []);
    assert.deepEqual((await current()).allowlist, ["ou_alice"]);
    assert.equal((await current()).pushTarget, null);
    assert.deepEqual(errors, []);
  } finally {
    await controller.stop();
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("management mentions follow the original text in groups and DMs, independent of SDK order", async () => {
  const fake = fakeSdk(), transport = new LarkTransport(config, undefined, fake.sdk);
  const received: IncomingMessage[] = [];
  const starting = transport.start(async message => { received.push(message); });
  await fake.ready(); await starting;
  try {
    await fake.emit({ ...textEvent, message: { ...textEvent.message, chat_type: "group", mentions: [alice, bot],
      content: JSON.stringify({ text: "@_user_1 授权 @_user_10" }) } });
    await fake.emit({ ...textEvent, message: { ...textEvent.message, mentions: [bob],
      content: JSON.stringify({ text: "授权 @_user_2" }) } });
    await fake.emit({ ...textEvent, message: { ...textEvent.message, mentions: [bob, alice],
      content: JSON.stringify({ text: "撤销 @_user_10 和 @_user_2" }) } });
    await fake.emit({ ...textEvent, message: { ...textEvent.message, mentions: [bob, bot],
      content: JSON.stringify({ text: "allow @_user_2 @_user_1" }) } });
    await fake.emit({ ...textEvent, message: { ...textEvent.message, chat_type: "group", mentions: [bot],
      content: JSON.stringify({ text: "@_user_1 授权本群" }) } });
    assert.equal(received[0].text, "授权 @_user_10");
    assert.deepEqual(received.map(m => [m.managementText, m.mentionedUsers]), [
      ["授权 @user", ["ou_alice"]], ["授权 @user", ["ou_bob"]], ["撤销 @user 和 @user", ["ou_alice", "ou_bob"]],
      ["allow @user", ["ou_bob"]], ["授权本群", undefined],
    ]);
  } finally { await transport.stop(); }
});

test("forged, duplicated, missing, non-human and ambiguous mentions cannot supply management input", async () => {
  const fake = fakeSdk(), transport = new LarkTransport(config, undefined, fake.sdk);
  const received: IncomingMessage[] = [];
  const starting = transport.start(async message => { received.push(message); });
  await fake.ready(); await starting;
  try {
    const cases: [string, unknown][] = [
      ["授权 @user", []], ["授权 @_user_2", []], ["授权 @user", [bob]],
      ["授权 @_user_2 @user", [bob]], ["授权 @_user_2 @_user_3", [bob]],
      ["授权 @_user_2 @_user_2", [bob]], ["授权 @_user_2", [bob, alice]],
      ["授权 @_user_2", [bob, { ...alice, key: bob.key }]],
      ["授权 @_user_2 @_user_10", [bob, { ...alice, id: bob.id }]],
      ["授权 @_user_2", [{ ...bob, mentioned_type: "bot" }]],
      ["授权 @_user_2", [{ ...bob, id: { open_id: "all" } }]],
      ["授权 @_user_2", [{ ...bob, id: { user_id: "ou_bob" } }]],
      ["授权 @_user_2", [{ ...bob, id: { open_id: "oc_room" } }]],
      ["授权 @_user_2", [null]], ["授权 @user", [{ ...bob, key: "@user" }]],
      ["授权 @_user_20", [bob]], ["授权 @_user_2suffix", [bob]],
      ["授权 @_user_2 @_user_1 @_user_1", [bob, bot]],
    ];
    for (const [text, mentions] of cases) {
      await fake.emit({ ...textEvent, message: { ...textEvent.message, mentions, content: JSON.stringify({ text }) } });
    }
    assert.equal(received.length, cases.length);
    for (const message of received) {
      assert.equal(message.managementText, undefined, message.text);
      assert.equal(message.mentionedUsers, undefined, message.text);
    }
  } finally { await transport.stop(); }
});

test("posts, reply threads and mixed content never supply management input", async () => {
  const fake = fakeSdk(), transport = new LarkTransport(config, undefined, fake.sdk);
  const received: IncomingMessage[] = [];
  const starting = transport.start(async message => { received.push(message); });
  await fake.ready(); await starting;
  try {
    const text = "授权 @_user_2";
    for (const fields of [
      { parent_id: "om_parent" }, { root_id: "om_root" }, { thread_id: "omt_thread" },
      { content: JSON.stringify({ text, files: [{ file_key: "file-key" }] }) },
      { message_type: "post", content: JSON.stringify({ content: [[{ tag: "text", text }]] }) },
    ]) {
      await fake.emit({ ...textEvent, message: { ...textEvent.message, mentions: [bob], content: JSON.stringify({ text }), ...fields } });
    }
    assert.equal(received.length, 5);
    for (const message of received) {
      assert.equal(message.text, text);
      assert.equal(message.managementText, undefined);
      assert.equal(message.mentionedUsers, undefined);
    }
  } finally { await transport.stop(); }
});

test("standalone files and images stream from their own message only during authorized preparation", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-direct-"));
  const fake = fakeSdk(), transport = new LarkTransport(config, undefined, fake.sdk, root);
  fake.messageResource.get = async (payload: any) => {
    fake.calls.resource.push(payload);
    return { headers: {}, getReadableStream: () => Readable.from([Buffer.from("chunk"), Buffer.from("two")]) };
  };
  const received: IncomingMessage[] = [];
  const starting = transport.start(async message => { received.push(message); });
  await fake.ready(); await starting;
  try {
    const file = { ...textEvent.message, message_type: "file",
      content: JSON.stringify({ file_key: "file-key", file_name: "form.xlsx" }) };
    const image = { ...textEvent.message, message_id: "om_photo", chat_type: "group", message_type: "image",
      content: JSON.stringify({ image_key: "image-key" }) };
    await fake.emit({ ...textEvent, message: file });
    await fake.emit({ ...textEvent, message: { ...image, mentions: [alice] } });
    await fake.emit({ ...textEvent, message: { ...image, mentions: [bot] } });
    assert.equal(received.length, 2);
    assert.deepEqual(received[0].resourceReferences, [{ key: "file-key", name: "form.xlsx", type: "file", apiType: "file" }]);
    assert.deepEqual(received[1].resourceReferences, [{ key: "image-key", name: "image.bin", type: "image", apiType: "image" }]);
    assert.equal(fake.calls.resource.length, 0);
    for (const message of received) {
      assert.equal(message.text, "");
      assert.equal(message.managementText, undefined);
      assert.equal(message.unsupported, undefined);
      const prepared = await transport.prepareMessage(message);
      const attachment = prepared.attachments?.[0];
      assert(attachment?.status === "ready");
      assert.equal(attachment.sourceMessageId, message.id);
      assert.equal(attachment.type, message.resourceReferences![0].type);
      assert.equal(await readFile(attachment.path, "utf8"), "chunktwo");
    }
    assert.deepEqual(fake.calls.resource, [
      { path: { message_id: "om_1", file_key: "file-key" }, params: { type: "file" } },
      { path: { message_id: "om_photo", file_key: "image-key" }, params: { type: "image" } },
    ]);
  } finally { await transport.stop(); await rm(root, { recursive: true, force: true }); }
});

test("voice, native videos, links, cards and merged forwards retain data, never command authority", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-inbox-"));
  const fake = fakeSdk(), transport = new LarkTransport(config, undefined, fake.sdk, root);
  const received: IncomingMessage[] = [];
  const starting = transport.start(async message => { received.push(message); });
  await fake.ready(); await starting;
  const post = { content: [[{tag:"a", text:"周报", href:"https://example.feishu.cn/docx/doc1"}]] };
  const emit = (message_type: string, content: object) => fake.emit({ ...textEvent, message: {
    ...textEvent.message, message_type, message_id: "om_" + message_type, content: JSON.stringify(content),
  } });
  try {
    await emit("audio", {file_key:"voice",duration:1200});
    await emit("media", {file_key:"media",file_name:"clip.mp4"});
    await emit("post", post);
    await emit("interactive", {body:{elements:[{tag:"div",text:{tag:"plain_text",content:"/new"},value:"secret"}]}});
    await emit("merge_forward", {create_message_ids:["om_outside"]});
    await fake.emit({ ...textEvent, message: { ...textEvent.message, message_type:"merge_forward", content:"Merged and Forwarded Message" } });
    await emit("interactive", {title:"Release",elements:[[{tag:"a",text:"View",href:"https://example.com/one"},
      {tag:"button",text:{content:"more"},url:"https://example.com/two",value:{token:"not visible"}}]]});
    const [voice,video,link,card,forward,placeholder,release] = received;
    assert.ok(placeholder.mergedForward);
    assert.equal(release.quotedText,"Release\nView (https://example.com/one)\nmore (https://example.com/two)");
    assert.equal(voice.resourceReferences?.[0].type,"audio");
    assert.equal(video.resourceReferences?.[0].type,"video");
    assert.equal(link.text, "周报 (https://example.feishu.cn/docx/doc1)");
    assert.equal(card.text,"");
    assert.equal(card.quotedText,"/new");
    assert.equal(forward.text,"");
    assert.ok(forward.mergedForward);
    assert.equal(fake.calls.get.length + fake.calls.resource.length,0);
    fake.api.get = async (payload: any) => {
      fake.calls.get.push(payload);
      return { code:0, data:{ items:[
        { message_id:"b",msg_type:"post",sender:{id:"ou_member"},create_time:"2",body:{content:JSON.stringify(post)} },
        { message_id:"a",msg_type:"text",create_time:"1",body:{content:'{"text":"/stop"}'} },
        { message_id:"d",msg_type:"sticker",create_time:"4",body:{content:"{}"} },
        { message_id:"c",msg_type:"audio",create_time:"3",body:{content:'{"file_key":"key"}'} },
      ] } };
    };
    fake.messageResource.get = async (payload: any) => {
      fake.calls.resource.push(payload);
      return {headers:{},getReadableStream:()=>Readable.from(["audio"])};
    };
    const result = await transport.prepareMessage(forward);
    assert.match(result.quotedText!,/\/stop[\s\S]*ou_member[\s\S]*docx\/doc1/);
    assert.match(result.quotedText!,/未支持的消息：sticker/);
    assert.equal(result.text,"");
    assert.equal(result.managementText,undefined);
    assert.equal(result.resourceReferences,undefined);
    assert.equal(result.attachments?.[0].type,"audio");
    assert.deepEqual(fake.calls.get.map(call=>call.path.message_id),["om_merge_forward"]);
    assert.equal(fake.calls.resource[0].path.message_id,"om_merge_forward");
    assert.equal((await transport.prepareMessage(voice)).attachments?.[0].type,"audio");
  } finally { await transport.stop(); await rm(root,{recursive:true,force:true}); }
});

test("unusable standalone resources and unsupported message types stay non-executable", async () => {
  const fake = fakeSdk(), transport = new LarkTransport(config, undefined, fake.sdk);
  const received: IncomingMessage[] = [];
  const starting = transport.start(async message => { received.push(message); });
  await fake.ready(); await starting;
  try {
    for (const [message_type, content] of [
      ["file", '{"file_name":"/new","text":"/new"}'], ["image", '{"image_key":" "}'],
      ["file", "malformed"], ["share_chat", '{"text":"授权本群"}'], ["audio", '{"file_key":" "}'],
    ]) {
      await fake.emit({ ...textEvent, message: { ...textEvent.message, message_type, content } });
    }
    assert.equal(received.length, 5);
    for (const message of received) {
      assert.ok(message.unsupported);
      assert.equal(message.resourceReferences, undefined);
      assert.equal(message.managementText, undefined);
      assert.equal(message.commandText, undefined);
    }
    assert.equal(fake.calls.resource.length, 0);
  } finally { await transport.stop(); }
});

test("reports an unsupported post payload instead of treating it as an empty prompt", async () => {
  const fake = fakeSdk(); const transport = new LarkTransport(config, undefined, fake.sdk);
  const received: any[] = [];
  const starting = transport.start(async (message) => { received.push(message); });
  await fake.ready(); await starting;
  try {
    await fake.emit({ ...textEvent, message: { ...textEvent.message, message_type: "post", content: JSON.stringify({ unknown: true }) } });
    assert.deepEqual(received[0], { id: "om_1", userId: "ou_1", chatId: "oc_1", text: "(post content unavailable)", unsupported: "content" });
  } finally { await transport.stop(); }
});

test("parses Feishu flat posts with an uploaded file", async () => {
  const fake = fakeSdk(); const transport = new LarkTransport(config, undefined, fake.sdk);
  const received: any[] = [];
  const starting = transport.start(async (message) => { received.push(message); });
  await fake.ready(); await starting;
  try {
    await fake.emit({ ...textEvent, message: { ...textEvent.message, message_type: "post", content: JSON.stringify({
      title: "", content: [[{ tag: "text", text: "帮我填一下", style: [] }]],
      files: [{ file_key: "file-key", file_name: "form.xlsx" }],
    }) } });
    assert.equal(received[0].text, "帮我填一下");
    assert.deepEqual(received[0].resourceReferences, [{ key: "file-key", name: "form.xlsx", type: "file", apiType: "file" }]);
  } finally { await transport.stop(); }
});

test("captures a reply parent and caches its file resource for the authorized controller", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-file-cache-"));
  const fake = fakeSdk();
  fake.api.get = async (payload: any) => {
    fake.calls.get.push(payload);
    return { code: 0, data: { items: [{ message_id: "om_file", chat_id: "oc_1", msg_type: "file",
      body: { content: JSON.stringify({ file_key: "file-key", file_name: "../report.csv", text: "quoted text" }) } }] } };
  };
  fake.messageResource.get = async (payload: any) => {
    fake.calls.resource.push(payload);
    return { headers: { "content-length": "7" }, getReadableStream: () => Readable.from([Buffer.from("a,b\n1,2")]) };
  };
  const transport = new LarkTransport(config, undefined, fake.sdk, root);
  const received: any[] = [];
  try {
    const starting = transport.start(async (message) => { received.push(message); });
    await fake.ready(); await starting;
    await fake.emit({ ...textEvent, message: { ...textEvent.message, parent_id: "om_file" } });
    assert.equal(received[0].parentMessageId, "om_file");
    const prepared = await transport.prepareMessage(received[0]);
    assert.equal(prepared.quotedText, "quoted text");
    const attachment = prepared.attachments?.[0];
    assert.equal(attachment?.name, "report.csv");
    assert(attachment?.status === "ready");
    assert.equal(await readFile(attachment.path, "utf8"), "a,b\n1,2");
    assert.deepEqual(fake.calls.resource[0], { path: { message_id: "om_file", file_key: "file-key" }, params: { type: "file" } });
    await transport.prepareMessage(received[0]);
    assert.equal(fake.calls.resource.length, 1, "the second reference reuses the persistent cache");
  } finally { await transport.stop(); await rm(root, { recursive: true, force: true }); }
});

test("quoted posts reuse the normal parser for text and embedded resources", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-quoted-post-"));
  try {
    for (const wrapped of [false, true]) {
      const fake = fakeSdk();
      const post = { title: "Report", content: [[{ tag: "text", text: "Body" },
        { tag: "img", image_key: "quoted-image" }, { tag: "file", file_key: "quoted-file", file_name: "report.csv" }]] };
      fake.api.get = async () => ({ code: 0, data: { items: [{ message_id: "parent", chat_id: "oc_1", msg_type: "post",
        body: { content: JSON.stringify(wrapped ? { zh_cn: post } : post) } }] } });
      fake.messageResource.get = async (payload: any) => {
        fake.calls.resource.push(payload);
        return { headers: {}, getReadableStream: () => Readable.from([Buffer.from("data")]) };
      };
      const transport = new LarkTransport(config, undefined, fake.sdk, join(root, String(wrapped)));
      const prepared = await transport.prepareMessage({ id: "reply", userId: "ou_1", chatId: "oc_1", text: "explain", parentMessageId: "parent" });
      assert.match(prepared.quotedText!, /Report\nBody/);
      assert.equal(prepared.attachments?.length, 2);
      assert(prepared.attachments!.every((file) => file.status === "ready" && file.sourceMessageId === "parent"));
      assert.deepEqual(fake.calls.resource.map((call) => call.path.file_key), ["quoted-image", "quoted-file"]);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("reply attachments survive both quoted attachments and an unreadable parent", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-reply-attachments-"));
  try {
    for (const kind of ["text", "file", "missing", "invalid", "other-chat", "error"]) {
      const fake = fakeSdk();
      fake.api.get = async () => {
        if (kind === "error") throw new Error("private error");
        return { code: 0, data: { items: kind === "missing" ? [] : [{ message_id: "parent",
          chat_id: kind === "other-chat" ? "oc_other" : "oc_1", msg_type: kind,
          body: { content: kind === "invalid" ? "invalid json" : JSON.stringify({ text: "Old message", file_key: "old-file", file_name: "old.txt" }) } }] } };
      };
      fake.messageResource.get = async (payload: any) => {
        fake.calls.resource.push(payload);
        return { headers: {}, getReadableStream: () => Readable.from([Buffer.from("data")]) };
      };
      const transport = new LarkTransport(config, undefined, fake.sdk, join(root, kind));
      const prepared = await transport.prepareMessage({ id: "reply", userId: "ou_1", chatId: "oc_1", text: "analyze", parentMessageId: "parent",
        resourceReferences: [{ key: "new-image", name: "image.bin", type: "image", apiType: "image" }] });
      assert.equal(prepared.attachments?.[0]?.status, "ready");
      assert.equal(prepared.attachments?.[0]?.sourceMessageId, "reply");
      assert.deepEqual(fake.calls.resource[0].path, { message_id: "reply", file_key: "new-image" });
      if (kind === "file") {
        assert.equal(prepared.attachments?.length, 2);
        assert.deepEqual(fake.calls.resource[1].path, { message_id: "parent", file_key: "old-file" });
      } else assert.equal(prepared.attachments?.length, 1);
      if (!["text", "file"].includes(kind)) assert.equal(prepared.preparationWarning, "referenced_message_unavailable");
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("extracts quoted text from an interactive card reply", async () => {
  const fake = fakeSdk();
  const report = "美股持仓复核完成｜账户权益约$84.55k。邮轮主题集中度约18.2%。";
  fake.api.get = async () => ({ code: 0, data: { items: [{ message_id: "om_card", chat_id: "oc_1", msg_type: "interactive",
    body: { content: JSON.stringify({ config: {}, elements: [{ tag: "markdown", content: report }] }) } }] } });
  const transport = new LarkTransport(config, undefined, fake.sdk);
  try {
    const prepared = await transport.prepareMessage({ id: "reply", userId: "ou_1", chatId: "oc_1", text: "邮轮是什么？", parentMessageId: "om_card" });
    assert.equal(prepared.quotedText, report);
  } finally { await transport.stop(); }
});

test("a quoted attachment download failure is isolated from the text request", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-file-failure-"));
  const fake = fakeSdk();
  fake.api.get = async () => ({ code: 0, data: { items: [{ message_id: "om_image", chat_id: "oc_1", msg_type: "image",
    body: { content: JSON.stringify({ image_key: "img-key" }) } }] } });
  fake.messageResource.get = async () => { throw new Error("secret SDK detail"); };
  const transport = new LarkTransport(config, undefined, fake.sdk, root);
  try {
    const prepared = await transport.prepareMessage({ ...textEvent.message, id: "request", userId: "ou_1", chatId: "oc_1",
      text: "analyze it", parentMessageId: "om_image" });
    assert.deepEqual(prepared.attachments, [{ status: "failed", type: "image", name: "image.bin",
      sourceMessageId: "om_image", error: "download_failed" }]);
    assert(!JSON.stringify(prepared).includes("secret SDK detail"));
  } finally { await rm(root, { recursive: true, force: true }); }
});

const fileMessage: IncomingMessage = { id: "attachment", userId: "ou_1", chatId: "oc_1", text: "read",
  resourceReferences: [{ key: "key", name: "a.pdf", type: "file", apiType: "file" }] };

function stalledStream() {
  let began!: () => void;
  const reading = new Promise<void>(resolve => { began = resolve; });
  // Even destroy() cannot resolve a pending next() inside Readable.from().
  const stream = Readable.from((async function* () {
    yield Buffer.from("partial");
    began();
    await new Promise<void>(() => {});
  })());
  return { stream, reading };
}

test("an idle resource stream times out, leaves no cache entry and allows retry", { timeout: 5000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lark-stalled-"));
  const fake = fakeSdk(), stalled = stalledStream();
  const transport = new LarkTransport(config, undefined, fake.sdk, root);
  const original = fake.messageResource.get;
  fake.messageResource.get = async () => ({ headers: {}, getReadableStream: () => stalled.stream });
  (t.mock.timers as any).enable({ apis: ["setTimeout"] });
  try {
    const pending = transport.prepareMessage(fileMessage);
    await stalled.reading;
    t.mock.timers.tick(30_000);
    assert.equal((await pending).attachments?.[0].status, "failed");
    assert(stalled.stream.destroyed);
    assert.deepEqual(await readdir(root), []);
    fake.messageResource.get = original;
    assert.equal((await transport.prepareMessage(fileMessage)).attachments?.[0].status, "ready");
  } finally { stalled.stream.destroy(); await rm(root, { recursive: true, force: true }); }
});

test("/stop releases a stalled quote lookup and late SDK failures never retry", { timeout: 5000 }, async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "lark-quote-stop-"));
  const cfg: BotConfigV2 = { ...config, version: 2, adminId: "ou_1", allowlist: [], pushTarget: null, commands: {} };
  await writePrivateJson(join(stateDir, "config.json"), cfg);
  const fake = fakeSdk(), transport = new LarkTransport(cfg, undefined, fake.sdk);
  let began!: () => void, fail!: () => void, attempts = 0;
  const started = new Promise<void>(resolve => { began = resolve; });
  fake.api.get = () => new Promise((_, reject) => {
    attempts++; fail = () => reject(Error("late failure")); began();
  });
  const prompts: string[] = [];
  const bot = new BotController({ config: cfg, stateDir, transport,
    workers: { async open() { return { async run(text) { prompts.push(text); }, async close() {} }; }, async close() {} } });
  const message = { id: "quote", userId: "ou_1", chatId: "oc_1", text: "explain" };
  try {
    const starting = bot.start(); await fake.ready(); await starting;
    await bot.receive({ ...message, parentMessageId: "parent" }); await started;
    await bot.receive({ ...message, id: "stop", text: "/stop" });
    await bot.receive({ ...message, id: "next", text: "next" });
    await bot.drain();
    assert.deepEqual(prompts, ["next"]);
    fail();
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(attempts, 1);
  } finally { fail?.(); await bot.stop(); await rm(stateDir, { recursive: true, force: true }); }
});

test("/stop and terminal SDK errors abort stalled streams and unblock the controller", { timeout: 5000 }, async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "lark-disconnect-"));
  const cfg: BotConfigV2 = { ...config, version: 2, adminId: "ou_1", allowlist: [], pushTarget: null, commands: {} };
  await writePrivateJson(join(stateDir, "config.json"), cfg);
  const cache = join(stateDir, "attachments");
  const fake = fakeSdk(), transport = new LarkTransport(cfg, undefined, fake.sdk, cache);
  let stalled = stalledStream(), stops = 0;
  fake.messageResource.get = async () => ({ headers: {}, getReadableStream: () => stalled.stream });
  const prompts: string[] = [];
  const bot = new BotController({ config: cfg, stateDir, transport, onStopped: () => { stops++; },
    workers: { async open() { return { async run(text) { prompts.push(text); }, async close() {} }; }, async close() {} } });
  try {
    const starting = bot.start(); await fake.ready(); await starting;
    await bot.receive(fileMessage);
    await stalled.reading;
    await bot.receive({ ...fileMessage, id: "stop", text: "/stop" });
    await bot.receive({ ...fileMessage, id: "next", text: "next", resourceReferences: undefined });
    await bot.drain();
    assert(stalled.stream.destroyed);
    assert.deepEqual(prompts, ["next"]);
    assert.deepEqual(await readdir(cache), []);
    stalled = stalledStream();
    await bot.receive({ ...fileMessage, id: "again" });
    await stalled.reading;
    fake.reconnecting();
    assert.equal(bot.status.active, true);
    fake.error();
    fake.error(); fake.reconnected();
    assert.equal(bot.status.active, false);
    assert.equal(bot.status.connection, "stopped");
    await bot.stop();
    assert(stalled.stream.destroyed);
    assert.deepEqual(await readdir(cache), []);
    assert.equal(stops, 1);
    assert.deepEqual(fake.calls.reply.map(call => call.path.message_id), ["stop", "again"]);
    assert.match(fake.calls.reply[1].data.content, /未执行/);
    assert.deepEqual(fake.calls.close, [{ force: true }]);
  } finally { stalled.stream.destroy(); await bot.stop(); await rm(stateDir, { recursive: true, force: true }); }
});

test("rejects a pending start on SDK failure or explicit stop and cleans up", async () => {
  const failed = fakeSdk();
  const failedTransport = new LarkTransport(config, undefined, failed.sdk);
  const failedStart = failedTransport.start(async () => {});
  failed.error();
  await assert.rejects(failedStart, /Lark 连接失败/);
  assert.equal(failedTransport.state, "stopped");
  assert.deepEqual(failed.calls.close, [{ force: true }]);

  const stopped = fakeSdk();
  const stoppedTransport = new LarkTransport(config, undefined, stopped.sdk);
  const stoppedStart = stoppedTransport.start(async () => {});
  await stoppedTransport.stop();
  await assert.rejects(stoppedStart, /Lark 连接已停止/);
  assert.equal(stoppedTransport.state, "stopped");
  assert.deepEqual(stopped.calls.close, [{ force: true }]);
});

test("times out an initial handshake and force-closes", async (t) => {
  (t.mock.timers as any).enable({ apis: ["setTimeout"] });
  const fake = fakeSdk();
  const transport = new LarkTransport(config, undefined, fake.sdk);
  const starting = transport.start(async () => {});
  (t.mock.timers as any).tick(30_000);
  await assert.rejects(starting, /Lark 连接超时/);
  assert.equal(transport.state, "stopped");
  assert.deepEqual(fake.calls.close, [{ force: true }]);
});

test("Markdown tables use JSON 2.0 cards for sends, replies and updates, and remain quotable", async () => {
  const fake = fakeSdk();
  const transport = new LarkTransport(config, undefined, fake.sdk);
  const text = "| 项目 | 状态 |\n| --- | --- |\n| 表格 | 支持 |";
  const expected = { schema: "2.0", config: { width_mode: "fill" },
    body: { elements: [{ tag: "markdown", content: text }] } };
  await transport.send("oc_1", text);
  await transport.send("oc_1", text, "om_1");
  await transport.update("out-1", text);
  for (const payload of [fake.calls.create[0], fake.calls.reply[0], fake.calls.patch[0]]) {
    assert.deepEqual(JSON.parse(payload.data.content), expected);
  }
  // The real API's default response is not the JSON used to send the card.
  fake.api.get = async (payload: any) => {
    fake.calls.get.push(payload);
    return { code: 0, data: { items: [{ message_id: "out-1", chat_id: "oc_1", msg_type: "interactive",
      body: { content: payload.params?.card_msg_content_type === "user_card_content"
        ? fake.calls.patch[0].data.content
        : JSON.stringify({ elements: [{ tag: "text", text: "请升级至最新版本客户端，以查看内容" }] }) } }] } };
  };
  const prepared = await transport.prepareMessage({ id: "reply", userId: "ou_1", chatId: "oc_1",
    text: "解释表格", parentMessageId: "out-1" });
  assert.equal(prepared.quotedText, text);
  assert.deepEqual(fake.calls.get[0], { path: { message_id: "out-1" },
    params: { card_msg_content_type: "user_card_content" } });
});

test("Markdown images without an image key degrade to text so the card is not rejected", async () => {
  const fake = fakeSdk();
  const transport = new LarkTransport(config, undefined, fake.sdk);
  await transport.update("out-1", [
    "![二维码](/home/u/auth.png)", "![](https://example.com/a.png \"t\")", "![ok](img_v3_02ad_abc-1)",
    "```md\n![raw](/keep.png)\n```",
  ].join("\n"));
  assert.equal(JSON.parse(fake.calls.patch[0].data.content).body.elements[0].content, [
    "🖼️ 二维码（/home/u/auth.png）", "[图片](https://example.com/a.png)", "![ok](img_v3_02ad_abc-1)",
    "```md\n![raw](/keep.png)\n```",
  ].join("\n"));
});

test("card PATCH delegates rate-limit retries to the card scheduler", async () => {
  const { CardUpdateRateLimit } = await import("../../../../packages/pi-lark/src/types.ts");
  const fake = fakeSdk(); let attempts = 0;
  const transport = new LarkTransport(config, undefined, fake.sdk);
  fake.api.patch = async () => { attempts++; return { code: 230429 }; };
  await assert.rejects(transport.update("card", "first"), CardUpdateRateLimit);
  fake.api.patch = async () => { attempts++; throw { response: { status: 429 } }; };
  await assert.rejects(transport.update("card", "second"), CardUpdateRateLimit);
  assert.equal(attempts, 2);
});

test("uses idempotent create/reply/patch cards and bounded HTTP/retries", async () => {
  const fake = fakeSdk();
  const transport = new LarkTransport(config, undefined, fake.sdk);
  assert.equal(await transport.send("oc_1", "progress"), "out-1");
  assert.equal(await transport.send("oc_1", "reply", "om_1"), "out-2");
  await transport.update("out-1", "updated");
  const create = fake.calls.create[0];
  assert.deepEqual(create.params, { receive_id_type: "chat_id" });
  assert.equal(create.data.receive_id, "oc_1");
  assert.equal(create.data.msg_type, "interactive");
  assert.match(create.data.uuid, /^[0-9a-f-]{36}$/);
  assert.equal(JSON.parse(create.data.content).body.elements[0].content, "progress");
  assert.equal(fake.calls.reply[0].path.message_id, "om_1");
  assert.notEqual(fake.calls.reply[0].data.uuid, create.data.uuid);
  assert.equal(fake.calls.patch[0].path.message_id, "out-1");
  const customCard = { schema: "2.0", body: { elements: [] } };
  assert.equal(await transport.sendCard("oc_1", customCard), "out-1");
  assert.equal(await transport.sendCard("oc_1", customCard, "om_2"), "out-2");
  assert.deepEqual(JSON.parse(fake.calls.create[1].data.content), customCard);
  assert.deepEqual(JSON.parse(fake.calls.reply[1].data.content), customCard);
  assert.equal(fake.calls.reply[1].path.message_id, "om_2");
  await fake.clientOptions().httpInstance.request({ timeout: 50_000, url: "token" });
  assert.equal(fake.calls.http[0].timeout, 10_000);

  let attempts = 0;
  const retriedUuids: string[] = [];
  (transport as any).client.im.v1.message.create = async (payload: any) => {
    retriedUuids.push(payload.data.uuid);
    return ++attempts < 3 ? { code: 90002 } : { code: 0, data: { message_id: "retried" } };
  };
  assert.equal(await transport.send("oc_1", "x"), "retried");
  assert.equal(attempts, 3);
  assert.equal(new Set(retriedUuids).size, 1);

  attempts = 0;
  (transport as any).client.im.v1.message.create = async () => { attempts++; return { code: 12345, data: { message_id: "bad" } }; };
  await assert.rejects(transport.send("oc_1", "x"), /Lark 接口请求失败/);
  assert.equal(attempts, 1);
});

test("real SDK startup sanitizes a tenant-token 21001 and reports it once", async () => {
  for (const brand of ["lark", "feishu"] as const) for (const status of [200, 400]) {
    const fake = fakeSdk();
    const reports: Error[] = [], calls: any[] = [];
    const cfg = { ...config, brand, appId: "cli_a/b ?", appSecret: "private-credential" };
    (fake.sdk as any).defaultHttpInstance = {
      post: async (url: string, data: any, options: any) => {
        calls.push({ url, data, options });
        const body = { code: 21001, msg: "private-credential server-secret" };
        if (status === 400) throw Object.assign(new Error("server-secret"), { response: { status, data: body } });
        return body;
      },
      request: async () => { throw new Error("unexpected API call"); },
    };
    const transport = new LarkTransport(cfg, error => reports.push(error), { ...fake.sdk, Client: ActualLark.Client } as unknown as LarkSdk);
    let message = "";
    await assert.rejects(transport.start(async () => {}), (error: Error) => { message = error.message; return true; });
    assert.match(message, /21001/);
    assert.ok(message.includes(`https://${brand === "lark" ? "open.larksuite.com" : "open.feishu.cn"}/app/cli_a%2Fb%20%3F`));
    assert.equal(message.includes("若使用豆包账号登录"), brand === "feishu");
    assert.match(message, /应用状态和安全设置/);
    assert.match(message, /管理员或官方支持/);
    assert.doesNotMatch(message, /private-credential|server-secret/);
    assert.deepEqual(reports.map(error => error.message), [message]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.timeout, 10_000);
    assert.equal(fake.calls.start, 0);
    assert.deepEqual(fake.calls.close, [{ force: true }]);
    assert.equal(transport.state, "stopped");
  }
});

test("startup does not interpret generic API 21001 or SDK error text as a token response", async () => {
  for (const result of [{ code: 21001, msg: "secret" }, new Error("21001 secret")]) {
    const fake = fakeSdk();
    const reports: Error[] = [];
    const sdk = { ...fake.sdk, Client: class {
      async request() { if (result instanceof Error) throw result; return result; }
    } } as unknown as LarkSdk;
    const transport = new LarkTransport(config, error => reports.push(error), sdk);
    await assert.rejects(transport.start(async () => {}), (error: Error) => {
      assert.doesNotMatch(error.message, /21001|secret|\/app\//);
      return true;
    });
    assert.ok(reports.every(error => !/21001|secret|\/app\//.test(error.message)));
  }
});

test("real SDK Client sends tenant-token and message HTTP through the timeout wrapper", async () => {
  const fake = fakeSdk();
  const rawCalls: any[] = [];
  let messageRequests = 0;
  (fake.sdk as any).defaultHttpInstance = {
    request: async (options: any) => {
      rawCalls.push(options);
      if (++messageRequests === 1) throw new Error("temporary HTTP failure, secret details must not leak");
      return { code: 0, data: { message_id: "from-real-sdk" } };
    },
    post: async (url: string, data: any, options: any) => {
      rawCalls.push({ url, data, ...options });
      return { code: 0, tenant_access_token: "tenant-token", expire: 7200 };
    },
  };
  const sdk = { ...fake.sdk, Client: ActualLark.Client } as unknown as LarkSdk;
  const transport = new LarkTransport(config, undefined, sdk);
  assert.equal(await transport.send("oc_1", "hello"), "from-real-sdk");
  assert.ok(rawCalls.some((call) => String(call.url).includes("tenant_access_token")));
  assert.ok(rawCalls.some((call) => String(call.url).includes("/im/v1/messages")));
  assert.ok(rawCalls.every((call) => call.timeout === 10_000));
  assert.equal(messageRequests, 2);
  const sends = rawCalls.filter((call) => String(call.url).includes("/im/v1/messages"));
  assert.equal(sends[0].data.uuid, sends[1].data.uuid);
});

test("real SDK discovers the alternate WS region and reuses it without changing the brand or REST domain", async () => {
  const fake = fakeSdk();
  const requests: any[] = [];
  (fake.sdk as any).defaultHttpInstance.request = async (options: any) => {
    requests.push(options);
    return options.url.startsWith("https://open.larksuite.com")
      ? { code: 1000040351, msg: "Incorrect domain name", data: {} }
      : { code: 0, data: { URL: "wss://example.invalid/ws?device_id=1&service_id=2", ClientConfig: {} } };
  };
  new LarkTransport(config, undefined, fake.sdk);
  const ws = new ActualLark.WSClient(fake.clientOptions());
  try {
    assert.equal((await (ws as any).pullConnectConfig()).ok, true);
    assert.equal((await (ws as any).pullConnectConfig()).ok, true);
    assert.deepEqual(requests.map((request) => request.url), [
      "https://open.larksuite.com/callback/ws/endpoint",
      "https://open.feishu.cn/callback/ws/endpoint",
      "https://open.feishu.cn/callback/ws/endpoint",
    ]);
    assert(requests.every((request) => request.data.AppID === config.appId && request.data.AppSecret === config.appSecret));
    assert(requests.every((request) => request.timeout === 10_000));
    assert.equal(config.brand, "lark");
    assert.equal(fake.clientOptions().domain, "https://open.larksuite.com");
  } finally { ws.close({ force: true }); }
});

test("WS region fallback is bidirectional, bounded, and excludes other errors and REST calls", async () => {
  const fake = fakeSdk();
  const urls: string[] = [];
  let code = 1000040351;
  let networkFailure = false;
  (fake.sdk as any).defaultHttpInstance.request = async (options: any) => {
    urls.push(options.url);
    if (networkFailure) throw new Error("network failure");
    return { code };
  };
  new LarkTransport({ ...config, brand: "feishu" }, undefined, fake.sdk);
  const http = fake.clientOptions().httpInstance;
  const endpoint = "https://open.feishu.cn/callback/ws/endpoint";
  assert.deepEqual(await http.request({ url: endpoint }), { code });
  assert.deepEqual(urls.splice(0), [endpoint, "https://open.larksuite.com/callback/ws/endpoint"], "both domains fail: only one retry");
  code = 1000040343;
  assert.deepEqual(await http.request({ url: endpoint }), { code });
  assert.deepEqual(urls.splice(0), [endpoint], "do not retry credentials/permission errors");
  networkFailure = true;
  await assert.rejects(http.request({ url: endpoint }), /network failure/);
  assert.deepEqual(urls.splice(0), [endpoint]);
  networkFailure = false;
  code = 1000040351;
  const rest = "https://open.feishu.cn/open-apis/bot/v3/info";
  await http.request({ url: rest });
  assert.deepEqual(urls.splice(0), [rest], "do not reroute REST calls");
  code = 0;
  await http.request({ url: endpoint });
  assert.deepEqual(urls.splice(0), [endpoint], "normal Feishu connections are unchanged");
});

test("the WebSocket client is constructed exactly as the shipping version did", async () => {
  let wsOptions: any, clientOptions: any;
  const fake = fakeSdk();
  const sdk = {
    ...fake.sdk,
    Client: class { constructor(options: any) { clientOptions = options; } im = {} as any;
      async request() { return { code: 0, bot: { open_id: "ou_bot" } }; } },
    WSClient: class { constructor(options: any) { wsOptions = options; } async start() {} close() {} },
  } as unknown as LarkSdk;
  new LarkTransport(config, undefined, sdk);

  // Every option the SDK sees matches v0.1.0. Messages went missing each time
  // this construction was "improved", so it is pinned rather than reasoned about.
  assert.equal(wsOptions.httpInstance, clientOptions.httpInstance);
  assert.equal(wsOptions.loggerLevel, 0);
  assert.equal(wsOptions.logger, clientOptions.logger);
  assert.equal(typeof wsOptions.handshakeTimeoutMs, "number");
});

test("a mention of the bot is stripped in a direct chat too, so commands survive it", async () => {
  const fake = fakeSdk();
  const transport = new LarkTransport(config, undefined, fake.sdk);
  const received: any[] = [];
  const starting = transport.start(async (message) => { received.push(message); });
  await fake.ready(); await starting;
  try {
    // Tapping the bot's avatar in a direct chat puts a placeholder key in the
    // text. Left in place it hides "/new" from the command parser, and the
    // model answers instead of the session being reset.
    await fake.emit({ ...textEvent, message: { ...textEvent.message,
      content: JSON.stringify({ text: "@_user_1 /new" }),
      mentions: [{ key: "@_user_1", id: { open_id: "ou_bot" } }] } });
    // Someone else's mention is the sender's own text and stays untouched.
    await fake.emit({ ...textEvent, message: { ...textEvent.message, message_id: "om_2",
      content: JSON.stringify({ text: "@_user_1 看看" }),
      mentions: [{ key: "@_user_1", id: { open_id: "ou_other" } }] } });
    assert.deepEqual(received.map((m) => m.text), ["/new", "@_user_1 看看"]);
  } finally { await transport.stop(); }
});
