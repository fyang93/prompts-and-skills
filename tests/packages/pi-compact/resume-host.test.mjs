import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { estimateTokens } from "@earendil-works/pi-coding-agent";
import compact from "../../../packages/pi-compact/extensions/index.ts";

const cli = process.env.PI_COMPACT_TEST_CLI ?? fileURLToPath(new URL("./bundle/cli.js", import.meta.resolve("@earendil-works/pi-coding-agent")));
const extension = fileURLToPath(new URL("../../../packages/pi-compact/extensions/index.ts", import.meta.url));
const contextWindow = 65536;

test("Pi archives one oversized tool batch and resumes in a fresh CLI without extra requests", t => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-compact-resume-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const sessions = join(cwd, "sessions");
  const provider = join(cwd, "offline.ts");
  writeFileSync(provider, `
    import { appendFileSync } from "node:fs";
    import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
    import { Type } from "typebox";

    export default function (pi) {
      pi.registerTool({
        name: "sample", label: "Sample", description: "Return synthetic evidence",
        parameters: Type.Object({}),
        async execute(id) {
          return { content: [{ type: "text", text: id + "x".repeat(120000) }] };
        },
      });
      const fake = createFauxCore({
        provider: "offline", models: [{ id: "test", contextWindow: ${contextWindow}, maxTokens: 1024 }],
      });
      const batch = ["left", "right"].map(id => fauxToolCall("sample", {}, { id }));
      fake.setResponses(process.env.PHASE === "resume" ? [() => fauxAssistantMessage("Resumed safely")] : [
        () => fauxAssistantMessage(batch, { stopReason: "toolUse" }),
        () => fauxAssistantMessage("Batch finished"),
      ]);
      pi.registerProvider("offline", {
        api: fake.api, models: fake.models, apiKey: "dummy", baseUrl: "https://offline.invalid",
        streamSimple(model, context, options) {
          const messages = context.messages.filter(m => m.role !== "system");
          appendFileSync("calls.jsonl", JSON.stringify(messages) + "\\n");
          return fake.streamSimple(model, context, options);
        },
      });
    }
  `);

  function run(phase, prompt) {
    const child = spawnSync(process.execPath, [
      cli, "-p", "--session-dir", sessions, ...(phase === "resume" ? ["--continue"] : []),
      "--no-extensions", "--no-builtin-tools",
      "--no-skills", "--no-context-files", "--no-mcp", "-e", provider, "-e", extension,
      "--model", "offline/test", prompt,
    ], {
      cwd, encoding: "utf8", timeout: 15000, killSignal: "SIGKILL",
      env: { HOME: cwd, PI_CODING_AGENT_DIR: cwd, PI_OFFLINE: "1", PATH: process.env.PATH, PHASE: phase },
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
    return child.stdout;
  }

  const lines = path => readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line));
  const calls = () => lines(join(cwd, "calls.jsonl"));
  const cuts = entries => entries.filter(e => e.type === "compaction");
  assert.match(run("start", "Collect synthetic sample K47"), /Batch finished/);
  assert.equal(calls().length, 2, "one tool request and one answer");
  const session = join(sessions, readdirSync(sessions).find(f => f.endsWith(".jsonl")));
  const entries = lines(session);
  const results = entries.filter(e => e.message?.role === "toolResult");
  assert.deepEqual(results.map(e => e.message.toolCallId).sort(), ["left", "right"]);
  assert.ok(results.every(e => !e.message.isError));
  const batch = entries.find(e => e.message?.stopReason === "toolUse");
  assert.deepEqual(batch.message.content.map(c => c.id), ["left", "right"]);
  assert.ok(results.reduce((n, e) => n + estimateTokens(e.message), 0) > contextWindow * 0.9);
  assert.equal(cuts(entries).length, 1);
  const [cut] = cuts(entries);
  assert.equal(cut.parentId, results.at(-1).id);
  // Pi persists a null boundary as the compaction entry’s own ID.
  assert.equal(cut.firstKeptEntryId, cut.id);
  assert.equal(cut.fromHook, true);
  assert.match(cut.summary, /K47/);
  assert.ok(cut.summary.length <= 11000);

  assert.match(run("resume", "Continue once"), /Resumed safely/);
  const resumed = lines(session);
  assert.equal(resumed[0].id, entries[0].id);
  assert.deepEqual(cuts(resumed).map(e => e.id), [cut.id], "restart must not compact the same batch again");
  assert.equal(resumed.at(-1).message.content[0].text, "Resumed safely");
  const requests = calls();
  assert.equal(requests.length, 3, "restart needs only one answer");
  const [, afterCut, afterRestart] = requests;
  assert.deepEqual(afterCut.map(m => m.role), ["user"]);
  assert.deepEqual(afterRestart.map(m => m.role), ["user", "assistant", "user"]);
  for (const messages of [afterCut, afterRestart]) {
    assert.ok(messages[0].content[0].text.includes(cut.summary), "missing checkpoint");
    assert.ok(messages.every(m => m.content.every(block => block.type === "text")));
    assert.ok(messages.reduce((n, m) => n + estimateTokens(m), 0) < contextWindow * 0.2);
  }
  assert.equal(afterRestart[1].content[0].text, "Batch finished");
  assert.equal(afterRestart[2].content[0].text, "Continue once");
});

test("aborting a viable compaction cancels it; an aborted oversized turn emits no cut", () => {
  const hooks = {};
  compact({ on(name, handler) { hooks[name] = handler; }, registerTool() {}, getSettings: () => ({}) });
  const user = { role: "user", content: "keep working" };
  const message = { role: "assistant", content: [{ type: "toolCall", name: "sample", id: "a", arguments: {} }] };
  const result = { role: "toolResult", toolCallId: "a", toolName: "sample", content: [{ type: "text", text: "x".repeat(240000) }] };
  const branch = [user, message, result].map((message, i) => ({ type: "message", id: String(i), message }));
  const ctx = { model: { contextWindow }, sessionManager: { getBranch: () => branch } };
  const turn = { message, toolResults: [result], toolResultEntryIds: ["2"], entries: [] };
  assert.equal(hooks.turn_end({ ...turn, outcome: "aborted" }, ctx), undefined);
  assert.equal(hooks.turn_end({ ...turn, outcome: "completed" }, ctx).entries[0].type, "compaction");

  const event = {
    branchEntries: [...branch, { type: "message", id: "next", message: user }],
    preparation: { firstKeptEntryId: "next", messagesToSummarize: [user, message, result], turnPrefixMessages: [], tokensBefore: 60000 },
  };
  assert.deepEqual(hooks.session_before_compact({ ...event, signal: AbortSignal.abort() }, ctx), { cancel: true });
  const retry = hooks.session_before_compact({ ...event, signal: new AbortController().signal }, ctx);
  assert.equal(retry.compaction.firstKeptEntryId, "next");
});
