// Offline paired replay benchmark. Pass the path to a checked-out baseline
// entrypoint. --text includes the actual replay strings for token counting.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createFauxCore, fauxAssistantMessage as reply } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import compact from "../../../packages/pi-compact/extensions/index.ts";
import candidate from "../../../packages/pi-goal/extensions/index.ts";
import { open } from "./session.mjs";

const { default: baseline } = await import(pathToFileURL(process.argv[2]).href);
const cwd = mkdtempSync(join(tmpdir(), "pi-goal-pair-"));
const objective = "Review the website";
const retained = "keep the header";
const replacement = "Review the website locally; never publish. Keep the header.";
const prefix = "Earlier goal and later user history: ";

async function trial(extensions, snapshot, run) {
  const manager = SessionManager.inMemory(cwd, undefined, structuredClone(snapshot));
  const fake = createFauxCore({});
  const calls = [];
  fake.setResponses(Array.from({ length: 4 }, () => (ctx, options) => {
    calls.push({ body: JSON.stringify(ctx.messages), aborted: options.signal.aborted, replay:
      ctx.messages.find(m => typeof m.content === "string" && m.content.startsWith(prefix))?.content });
    return reply("Goal stopped: awaiting input");
  }));
  const session = await open(cwd, [], extensions, { manager, fake });
  const send = async text => { session.refreshContext(); await session.prompt(text); await session.waitForIdle(); };
  try {
    assert.equal(session.model.contextWindow, 128000);
    return await run({ session, manager, send, calls });
  } finally {
    session.dispose();
  }
}

// Both arms reopen a copy of the exact same Pi compaction.
async function fixture(size, sample, order) {
  const unit = ["Verify all local changes before proceeding. ", "const ok = checks.every(x => x.valid);\n",
    "agent-4927 job=preview path=/dashboard run_id=bc49c0a9f2e6135d\n",
    "在本地检查仪表盘布局并验证修复结果。"][sample];
  const data = unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
  const update = "Only work locally. " + data + " Never publish.";
  return trial(order(baseline), undefined, async ({ session, manager, send }) => {
    const user = content => manager.appendMessage({ role: "user", content, timestamp: Date.now() });
    await send("/goal OLD_TASK");
    const start = manager.getBranch().findLast(e => e.type === "custom_message" && e.details === "start").id;
    const target = user("OLD_ORDER " + data);
    const hidden = user("HIDDEN_NOTE");
    manager.appendMessage(reply("report ".repeat(14000)));
    user("verify layout");
    manager.appendMessage(reply("layout ".repeat(1200)));
    user("check titles");
    manager.appendMessage(reply("titles ".repeat(500)));
    session.refreshContext();
    session.settingsManager.getCompactionSettings = () => ({ enabled: true, reserveTokens: 16384, keepRecentTokens: 100 });
    await session.compact();
    const cut = manager.getBranch().findLast(e => e.type === "compaction");
    assert.equal(cut.details.piCompact, 1);
    const active = new Set(manager.buildContextEntries().map(e => e.id));
    for (const id of [start, target, hidden]) assert.ok(!active.has(id));
    manager.appendContextEdit(start, { content: objective });
    manager.appendContextEdit(target, { content: update });
    manager.appendContextEdit(hidden, null);
    user(retained);
    const later = manager.getBranch().filter(e => e.type === "message" && e.message.role === "user" &&
      !active.has(e.id) && e.id !== hidden && e.message.content !== retained)
      .map(e => e.id === target ? update : e.message.content);
    return { snapshot: [manager.getHeader(), ...manager.getEntries()], replay: prefix + JSON.stringify({ objective, later }),
      draft: [objective, update, "verify layout", "check titles", retained].join("\n\n") };
  });
}

async function measure(f, { session, manager, send, calls }, requests) {
  let input = "", draft;
  await session.bindExtensions({ mode: "tui", uiContext: {
    setStatus() {}, notify() {}, getEditorText: () => input, setEditorText(text) { input = text; },
    async editor(_, value) { draft = value; return replacement; },
  } });
  const leaf = manager.getLeafId();
  const start = performance.now();
  await send("/goal resume");
  const ms = performance.now() - start;
  const result = { ms, calls: calls.length, draft: draft !== undefined, roundTrip: false };
  if (calls.length) {
    assert.equal(calls.length, requests);
    for (const call of calls) {
      assert.ok(!draft && !input && !call.aborted);
      assert.ok(call.replay === f.replay);
      assert.ok(!/OLD_TASK|OLD_ORDER|HIDDEN_NOTE/.test(call.body));
      assert.equal(call.body.split(retained).length, 2);
    }
    result.bytes = Buffer.byteLength(calls[0].replay);
    if (process.argv.includes("--text")) result.text = calls[0].replay;
  } else {
    assert.equal(manager.getLeafId(), leaf);
    if (draft !== undefined) {
      assert.ok(draft === f.draft);
      assert.equal(input, "/goal " + replacement);
      const staged = input;
      input = "";
      await send(staged);
      manager.appendCompaction("brief", null, 50000);
      await send("/goal resume");
      assert.equal(calls.length, requests * 2);
      assert.ok(calls.every(c => !c.aborted && c.body.includes(replacement)));
      result.roundTrip = true;
    } else assert.equal(input, "");
  }
  return result;
}

try {
  for (const [first, order] of [["goal", g => [g, compact]], ["compact", g => [compact, g]]]) {
    for (const size of [0, 8400, 12000, 24000, 60000, 120000, 130000]) {
      for (let sample = 0; sample < 4; sample++) {
        const f = await fixture(size, sample, order);
        const arms = [["before", baseline], ["after", candidate]];
        if ((first === "goal") === (sample % 2 === 0)) arms.reverse();
        for (const [arm, extension] of arms) {
          const result = await trial(order(extension), f.snapshot, ctx => measure(f, ctx, extension === candidate ? 2 : 1));
          console.log(JSON.stringify({ first, size, sample, arm, ...result }));
        }
      }
    }
  }
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
