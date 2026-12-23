import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = process.env.PI_COMPACT_TEST_CLI ?? fileURLToPath(new URL("./bundle/cli.js", import.meta.resolve("@earendil-works/pi-coding-agent")));
const extension = fileURLToPath(new URL("../../../packages/pi-compact/extensions/index.ts", import.meta.url));

function auto(t, prompts, small=false) {
  const cwd = mkdtempSync(join(tmpdir(), "pi-compact-host-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const session = join(cwd, "session.jsonl");
  const provider = join(cwd, "offline.ts");
  writeFileSync(join(cwd, "settings.json"), JSON.stringify({
    compaction: small ? {enabled:true} : { enabled: true, reserveTokens: 48000, keepRecentTokens: 1000 },
    cacheWarming: "off",
  }));
  writeFileSync(provider, `
    import { appendFileSync } from "node:fs";
    import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai";

    export default function (pi) {
      pi.on("session_before_compact", e => {
        appendFileSync("attempts.jsonl", JSON.stringify({reason:e.reason,keep:e.preparation.firstKeptEntryId})+"\\n");
      });
      const fake = createFauxCore({
        provider: "offline", models: [{ id: "test", contextWindow: ${small?40000:65536}, maxTokens: 1024 }],
      });
      pi.registerProvider("offline", {
        api: fake.api, models: fake.models, apiKey: "dummy", baseUrl: "https://offline.invalid",
        streamSimple(model, context, options) {
          appendFileSync("calls.jsonl", JSON.stringify(pi.getActiveTools()) + "\\n");
          // Pi ignores usage from messages timestamped before the last compaction.
          fake.setResponses([fauxAssistantMessage(${small?'"OK"':'"Done. ".repeat(220)'})]);
          return fake.streamSimple(model, context, options);
        },
      });
    }
  `);

  const child = spawnSync(process.execPath, [
    cli, "-p", "--session", session, "--no-extensions", "--no-builtin-tools",
    "--no-skills", "--no-context-files", "--no-mcp", "-e", provider, "-e", extension,
    "--model", "offline/test", ...prompts,
  ], {
    cwd, encoding: "utf8", timeout: 15000,
    env: { HOME: cwd, PI_CODING_AGENT_DIR: cwd, PI_OFFLINE: "1", PATH: process.env.PATH },
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  const readLines = path => readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line));
  const calls = readLines(join(cwd, "calls.jsonl"));
  assert.equal(calls.length, prompts.length);
  for (const tools of calls) assert.ok(tools.includes("session_recall"), "session_recall is not active");

  const entries=readLines(session);
  const checkpoints = entries.filter(entry => entry.type === "compaction");
  const attempts=readLines(join(cwd,"attempts.jsonl"));
  return {entries,checkpoints,attempts};
}

test("a small automatic cut can decline without looping, then a larger cut succeeds", t=>{
  const task=Array.from({length:5000},(_,i)=>String.fromCodePoint(20000+i)).join("");
  const {entries,checkpoints,attempts}=auto(t,[task,"p".repeat(90000),"q".repeat(90000)],true);
  const users=entries.filter(e=>e.message?.role==="user");
  assert.equal(attempts[0].reason,"threshold");
  assert.equal(attempts[0].keep,users[1].id);
  assert.ok(attempts.length<=6);
  assert.ok(!checkpoints.some(c=>c.firstKeptEntryId===users[1].id),"must decline rather than lose the task");
  assert.ok(checkpoints.some(c=>c.firstKeptEntryId===users[2].id));
});

test("Pi auto-compacts repeatedly with bounded local checkpoints and no extra model requests", t => {
  const prompts = Array.from({ length: 6 }, (_, i) => `Task ${i}: ` + "evidence ".repeat(4200));
  const {checkpoints}=auto(t,prompts);
  assert.ok(checkpoints.length >= 2, `Only ${checkpoints.length} compactions.`);
  assert.equal(new Set(checkpoints.map(c => c.firstKeptEntryId)).size, checkpoints.length);
  for (const { fromHook, summary } of checkpoints) {
    assert.equal(fromHook, true);
    assert.ok(summary.length > 0 && summary.length <= 11000, `Checkpoint length: ${summary.length}`);
  }
});
