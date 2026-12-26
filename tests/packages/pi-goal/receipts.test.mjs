import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createFauxCore, fauxAssistantMessage as reply, fauxToolCall as call } from "@earendil-works/pi-ai";
import { createCodemodeExtension, SessionManager } from "@earendil-works/pi-coding-agent";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import { open } from "./session.mjs";

const job = "11223344556677889900aabbccddeeff";
const watch = "1234567890abcdef";
const submitted = { status: "submitted", receipt: "pi.example", wake: true, wakeId: job };
const started = { ok: true, status: "started", id: watch, pid: 42, log: null };
const bash = (data, suffix = "") => {
  const line = typeof data === "string" ? data : JSON.stringify(data);
  const command = "printf '%s\\n' '" + line + "'" + suffix;
  return `tools.bash(${JSON.stringify({ command })})`;
};

async function check(t, code, id, expected) {
  const dir = mkdtempSync(join(tmpdir(), "pi-goal-receipts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manager = SessionManager.inMemory(dir);
  // Keep the SDK's spill file for long shell output inside this fixture.
  for (const [key, value] of Object.entries({ TMPDIR: dir, PI_WAKE_ACTIVE_SESSION: manager.getSessionId() })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  let requests = 0, status;
  const fake = createFauxCore({});
  fake.setResponses([
    reply(call("codemode", { code }), { stopReason: "toolUse" }),
    reply("Goal waiting: " + id),
    reply("Goal stopped: no matching job"),
  ].map(message => () => { requests++; return message; }));
  const events = [];
  const record = pi => pi.on("tool_result", e => { events.push(e); });
  const session = await open(dir, [], [createCodemodeExtension({ mode: "only", models: false }), record, goal],
    { manager, fake, tools: ["bash", "codemode"] });
  t.after(() => session.dispose());
  await session.bindExtensions({ mode: "tui", commandContextActions: { waitForIdle: () => session.waitForIdle() },
    uiContext: {
      getEditorText: () => "", notify() {}, setStatus(k, value) { if (k === "goal") status = value; },
      onTerminalInput() { return () => {}; },
    },
  });
  await session.prompt("/goal verify inventory");
  await session.waitForIdle();
  const outer = events.at(-1);
  assert.equal(outer?.toolName, "codemode");
  assert.equal(outer.isError, false, JSON.stringify(outer.content));
  if (expected) assert.ok(events.length > 1);
  for (const nested of events.slice(0, -1)) {
    assert.equal(nested.toolName, "bash");
    assert.equal(nested.parentToolCallId, outer.toolCallId);
  }
  assert.equal(requests, expected ? 2 : 3);
  assert.equal(!!status, expected);
}

const batch = [{ ...submitted, wakeId: "a".repeat(32) }, submitted];
const parallel = `return await Promise.allSettled([${bash(batch)}, ${bash(started)}])`;
test("nested delegate batch: can wait for the second submission", t => check(t, parallel, job, true));
test("parallel background launch: can wait for the other shell result", t => check(t, parallel, watch, true));
test("codemode can discard the receipt even when bash display output has scrolled past it", t =>
  check(t, `await ${bash(submitted, "; seq 3000")}`, job, true));

for (const [reason, code, id] of [
  ["receipt embedded in prose", `await ${bash("example: " + JSON.stringify(submitted))}`, job],
  ["script-generated output", `return ${JSON.stringify(submitted)}`, job],
  ["failed shell inside a successful script", `return await ${bash(submitted, "; exit 1")}`, job],
  ["receipt quoted in arbitrary JSON", `return await ${bash({ example: submitted })}`, job],
  ["delegate with a watch ID", `await ${bash({ ...submitted, wakeId: watch })}`, watch],
  ["watch with a delegate ID", `await ${bash({ ...started, id: job })}`, job],
  ["negative PID", `await ${bash({ ...started, pid: -1 })}`, watch],
  ["unsuccessful launch", `await ${bash({ ...started, ok: false })}`, watch],
]) test(reason + " cannot park a goal", t => check(t, code, id, false));
