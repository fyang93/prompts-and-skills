import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BotController } from "../../../../packages/pi-lark-bot/src/controller.ts";
import { updateConfig, writePrivateJson } from "../../../../packages/pi-lark-bot/src/storage.ts";
import type { BotConfigV2, BotTransport, IncomingMessage, ModelSpec, WorkerEvent, WorkerFactory } from "../../../../packages/pi-lark-bot/src/types.ts";

async function fixture(prefix: string, allowlist: string[]) {
  const stateDir = await mkdtemp(join(tmpdir(), prefix));
  const config: BotConfigV2 = {
    version: 2, brand: "feishu", appId: "cli_test", appSecret: "secret",
    adminId: "ou_admin", allowlist, groups: [], pushTarget: null, commands: {},
  };
  await writePrivateJson(join(stateDir, "config.json"), config);
  return { stateDir, config };
}

class Transport implements BotTransport {
  sent: string[] = [];
  async startStream(chat: string, text: string) {
    const id = await this.send(chat, text);
    return { update: (value: string) => this.update(id, value), close: async () => {} };
  }
  async start() {}
  async stop() {}
  async send(_chat: string, text: string) { this.sent.push(text); return `m_${this.sent.length}`; }
  async update(_id: string, _text: string) {}
}

function message(id: string, text: string, userId = "ou_user", chatId = `chat_${userId}`): IncomingMessage {
  return { id, text, userId, chatId };
}

test("/new and /model are scoped to the sender's DM or the current group", async () => {
  const { stateDir, config } = await fixture("lark-commands-", ["ou_alice", "ou_bob"]);
  const resets: string[] = [], models: Array<{ key: string; model: string }> = [];
  const selections = new Map<string, ModelSpec>();
  const workers: WorkerFactory = {
    async open() { throw new Error("commands must not create a normal prompt worker"); },
    async reset(key) { resets.push(key); selections.delete(key); },
    async getModel(key) { return selections.get(key); },
    async setModel(key, model) { selections.set(key, model); models.push({ key, model: `${model.provider}/${model.id}` }); },
    async close() {},
  };
  const transport = new Transport();
  const bot = new BotController({
    config, stateDir, transport, workers,
    defaultModel: { provider: "openai", id: "default" },
    availableModels: [{ provider: "openai", id: "default" }, { provider: "openai", id: "fast" }],
  });
  try {
    await bot.start();
    await bot.receive(message("denied-new", "/new", "ou_unknown"));
    await bot.receive(message("denied-model", "/model openai/fast", "ou_unknown"));
    await bot.receive({ ...message("unmentioned", "/new", "ou_admin", "oc_team"), chatType: "group", mentionedBot: false });
    await bot.drain();
    assert.equal(transport.sent.length, 0);
    await bot.receive(message("dm-new", "/new", "ou_alice"));
    await bot.receive({ ...message("group-new", "/new", "ou_bob", "oc_team"), chatType: "group", mentionedBot: true });
    await bot.receive(message("model", "/model openai/fast", "ou_alice"));
    await bot.receive(message("models", "/model", "ou_alice"));
    await bot.drain();
    assert.deepEqual(resets, ["ou_alice", "group:oc_team"]);
    assert.deepEqual(models, [{ key: "ou_alice", model: "openai/fast" }]);
    assert(transport.sent.includes("已开启新的 Pi 会话。"));
    assert(transport.sent.some((text) => text.includes("当前模型：openai/fast") && text.includes("openai/default")));
  } finally { await bot.stop(); await rm(stateDir, { recursive: true, force: true }); }
});

test("failed resets and model changes reply in-chat and leave the worker and picker live", async () => {
  const { stateDir, config } = await fixture("lark-command-fail-", ["ou_user"]);
  const replies: Array<{ chat: string; text: string; replyTo?: string }> = [], updates: string[] = [];
  const transport = Object.assign(new Transport(), {
    async send(chat: string, text: string, replyTo?: string) {
      replies.push({ chat, text, replyTo });
      return "progress";
    },
    async update(_id: string, text: string) { updates.push(text); },
    async sendCard() { return "picker"; },
    async updateCard() { updates.push("selected"); },
  });
  let emit!: (event: WorkerEvent) => void;
  let fail = true;
  const errors: unknown[] = [];
  const bot = new BotController({ config, stateDir, transport, onError: error => errors.push(error),
    availableModels: [{ provider: "p", id: "fast" }],
    workers: {
      async open() { return { async run(_text, send) { emit = send; }, async close() {} }; },
      async reset() { throw new Error("private reset error"); },
      async setModel() { if (fail) throw new Error("private model error"); },
      async close() {},
    },
  });
  const click = () => bot.handleModelCardAction("picker", "chat_ou_user", "ou_user", { action: "set_model", key: "p/fast" });
  try {
    await bot.start();
    await bot.receive(message("work", "hello"));
    await bot.receive(message("list", "/model"));
    await bot.receive(message("reset", "/new"));
    await bot.receive(message("change", "/model p/fast"));
    await bot.drain();
    await click();
    assert.deepEqual(replies.map(r => r.replyTo), ["reset", "change", "picker"]);
    assert(replies.every(r => r.chat === "chat_ou_user" && /失败/.test(r.text) && !r.text.includes("private")));
    assert.equal(errors.length, 3);
    emit({ type: "done", text: "still running" });
    await bot.drain();
    assert.deepEqual(updates, ["still running"]);
    fail = false;
    await click();
    emit({ type: "done", text: "obsolete" });
    await bot.drain();
    assert.deepEqual(updates, ["still running", "selected"]);
  } finally { await bot.stop(); await rm(stateDir, { recursive: true, force: true }); }
});

test("a failed /new or /model after pane closure drops the channel but keeps the picker retryable", async () => {
  const { stateDir, config } = await fixture("lark-closed-channel-", ["ou_user"]);
  let connected = false, interrupts = 0, selected = false;
  const transport = Object.assign(new Transport(), {
    async sendCard() { return "picker"; }, async updateCard() { selected = true; },
  });
  const failAfterClose = async () => { connected = false; throw Error("history write failed"); };
  const bot = new BotController({ config, stateDir, transport, availableModels: [{ provider: "p", id: "fast" }],
    workers: {
      async open() {
        connected = true;
        return { isConnected: () => connected, async run() {}, async interrupt() { interrupts++; }, async close() {} };
      },
      reset: failAfterClose, async setModel() { if (connected) await failAfterClose(); }, async close() {},
    },
  });
  try {
    await bot.start();
    for (const command of ["/new", "/model p/fast"]) {
      await bot.receive(message("work" + command, "hello"));
      await bot.receive(message("picker" + command, "/model"));
      await bot.receive(message(command, command)); await bot.drain();
      assert.match(transport.sent.at(-1)!, /失败/);
      await bot.receive(message("stop" + command, "/stop")); await bot.drain();
      assert.equal(interrupts, 0);
      assert.equal(transport.sent.at(-1), "当前没有会话。");
    }
    await bot.handleModelCardAction("picker", "chat_ou_user", "ou_user", { action: "set_model", key: "p/fast" });
    assert(selected);
  } finally { await bot.stop(); await rm(stateDir, { recursive: true, force: true }); }
});

test("/new invalidates old model cards including queued clicks without affecting other chats", async () => {
  const { stateDir, config } = await fixture("lark-card-reset-", ["ou_a", "ou_b"]);
  let id = 0;
  const changed: string[] = [];
  const transport = Object.assign(new Transport(), { async sendCard() { return "m" + ++id; }, async updateCard() {} });
  let begin!: () => void, release!: () => void, enqueued!: () => void;
  const bothQueued = new Promise<void>(resolve => { enqueued = resolve; });
  const entered = new Promise<void>(resolve => { begin = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const bot = new BotController({ config, stateDir, transport,
    availableModels: [{ provider: "p", id: "fast" }],
    onStatus() { if (bot.status.queued === 2) enqueued(); },
    workers: { async open() { throw Error("not a prompt"); }, async close() {},
      async reset() { begin(); await gate; }, async setModel(key) { changed.push(key); } } });
  const click = (id: string, who: string) => bot.handleModelCardAction(id, "chat_" + who, who, { action: "set_model", key: "p/fast" });
  try {
    await bot.start();
    for (const who of ["ou_a", "ou_b"]) { await bot.receive(message(who, "/model", who)); await bot.drain(); }
    await bot.receive(message("new", "/new", "ou_a")); await entered;
    const queued = click("m1", "ou_a");
    await Promise.race([bothQueued, queued]);
    assert.equal(bot.status.queued, 2, "an old click is waiting behind /new");
    release(); await queued; await bot.drain();
    await click("m1", "ou_a"); await click("m2", "ou_b");
    await bot.receive(message("fresh", "/model", "ou_a")); await bot.drain();
    await click("m3", "ou_a");
    assert.deepEqual(changed, ["ou_b", "ou_a"]);
  } finally { release(); await bot.stop(); await rm(stateDir, { recursive: true, force: true }); }
});

test("queued model callbacks wait for handoff and recheck revoked authorization", { timeout: 5000 }, async () => {
  const { stateDir, config } = await fixture("lark-card-queue-", ["ou_owner000"]);
  let release!: () => void, began!: () => void, enqueued!: () => void, changes = 0;
  const queued = new Promise<void>((resolve) => { enqueued = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { began = resolve; });
  const transport = Object.assign(new Transport(), { async sendCard() { return "picker"; }, async updateCard() {} });
  const bot = new BotController({
    config, stateDir, transport,
    availableModels: [{ provider: "p", id: "fast" }],
    onStatus() { if (bot.status.queued === 2) enqueued(); },
    workers: {
      async open() { return { async run() { began(); await gate; }, async close() {} }; },
      async setModel() { changes++; }, async close() { release(); },
    },
  });
  try {
    await bot.start(); await bot.receive(message("picker", "/model", "ou_owner000")); await bot.drain();
    await bot.receive(message("busy", "work", "ou_owner000")); await started;
    const action = bot.handleModelCardAction("picker", "chat_ou_owner000", "ou_owner000", { action: "set_model", key: "p/fast" });
    await Promise.race([queued, action]);
    assert.equal(bot.status.queued, 2, "the callback shares the chat's handoff queue");
    await updateConfig(stateDir, (draft) => { draft.allowlist = []; });
    assert.equal(changes, 0, "the callback must not close a worker during handoff");
    release(); await action; await bot.drain();
    assert.equal(changes, 0, "authorization is checked again when the queued callback runs");
  } finally { release(); await bot.stop(); await rm(stateDir, { recursive: true, force: true }); }
});

test("model cards require a live listener, an authorized operator and the correct private owner", async () => {
  const { stateDir, config } = await fixture("lark-card-auth-", ["ou_owner000"]);
  let cards = 0, updates = 0, changes = 0;
  const transport = Object.assign(new Transport(), {
    async sendCard() { return `card_${++cards}`; },
    async updateCard() { updates++; },
  });
  const bot = new BotController({
    config, stateDir, transport,
    availableModels: [{ provider: "p", id: "fast" }],
    workers: { async open() { throw new Error("unused"); }, async setModel() { changes++; }, async close() {} },
  });
  const choose = { action: "set_model", key: "p/fast" };
  try {
    await bot.start();
    await bot.receive({ ...message("group", "/model", "ou_owner000", "oc_group"), chatType: "group", mentionedBot: true });
    await bot.drain();
    await bot.receive(message("private", "/model", "ou_owner000"));
    await bot.drain();
    for (const operator of [undefined, "ou_unknown"]) {
      await bot.handleModelCardAction("card_1", "oc_group", operator, choose);
      await bot.handleModelCardAction("card_1", "oc_group", operator, { action: "providers" });
    }
    await bot.handleModelCardAction("card_1", "oc_other", "ou_owner000", choose);
    assert.equal(cards, 2);
    assert.equal(changes, 0); assert.equal(updates, 0);
    await updateConfig(stateDir, (draft) => { draft.allowlist.push("ou_member000"); });
    await bot.handleModelCardAction("card_2", "chat_ou_owner000", "ou_member000", choose);
    assert.equal(changes, 0, "authorized users still cannot change somebody else's private session");
    await bot.handleModelCardAction("card_1", "oc_group", "ou_member000", choose);
    assert.equal(changes, 1, "an authorized group member may change the shared model");
    await updateConfig(stateDir, (draft) => { draft.allowlist = ["ou_member000"]; });
    await bot.handleModelCardAction("card_2", "chat_ou_owner000", "ou_owner000", choose);
    assert.equal(changes, 1, "revocation also applies to old cards");
    await bot.stop();
    await bot.handleModelCardAction("card_1", "oc_group", "ou_member000", choose);
    assert.equal(changes, 1, "a stopped listener cannot act on an old callback");
  } finally { await bot.stop(); await rm(stateDir, { recursive: true, force: true }); }
});
