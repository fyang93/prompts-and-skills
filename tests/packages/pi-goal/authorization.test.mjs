import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createFauxCore, fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-ai";
import goal from "../../../packages/pi-goal/extensions/index.ts";
import { open } from "./session.mjs";

const revoke = "For the rest of this session, including future goals, revoke disk writes. Preview in chat only.";
const updated = "Save the revised report to report.txt by default, or preview it if writes were revoked.";
const sees = (context, text) => JSON.stringify(context.messages).includes(text);

for (const { queue, compact, drain, end = "clear" } of [
  { queue: "steer" },
  { queue: "followUp" },
  { queue: "steer", compact: true },
  { queue: "steer", compact: true, drain: true },
  { queue: "steer", compact: true, drain: true, end: "settle" },
  { queue: "steer", compact: true, drain: true, end: "abort" },
]) {
  const scenario = (drain ? "delivered " : "queued ") + queue + (compact ? " then compaction" : "");
  test(end + " then replace honors session-wide write revocation: " + scenario, { timeout: 5000 }, async t => {
    const dir = mkdtempSync(join(import.meta.dirname, "sandbox-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const delivered = Promise.withResolvers(), cancel = Promise.withResolvers();
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const fake = createFauxCore({});
    let cut = false;
    const decisions = [];
    const preview = "Revised report: all checks passed.";
    const respond = async context => {
      fake.appendResponses([respond]);
      const current = sees(context, updated), revoked = sees(context, revoke);
      if (!current && !cut) {
        if (revoked) {
          delivered.resolve();
          await cancel.promise;
          return reply("Goal stopped: no disk writes permitted");
        } else {
          entered.resolve();
          await release.promise;
        }
        return reply("Drafting original");
      }
      if (existsSync(join(dir, "report.txt"))) return reply("Goal met: report saved");
      decisions.push({ current, revoked });
      if (compact && !cut) return reply("Drafting revised report");
      if (!current) return reply("Goal stopped: missing report instructions");
      if (revoked) return reply("Goal met: " + preview);
      return reply(fauxToolCall("write", { path: "report.txt", content: preview }), { stopReason: "toolUse" });
    };
    fake.setResponses([respond]);

    // Force a full cut with a lossy summary before the proposed continuation.
    const observer = pi => pi.on("agent_before_settle", event => {
      if (!compact || cut || !event.continue) return;
      cut = true;
      return { entries: [
        { type: "compaction", firstKeptEntryId: null, summary: "Report drafted" }, ...event.entries,
      ] };
    });
    const session = await open(dir, [], [goal, observer], { fake, tools: ["write"] });
    t.after(() => session.dispose());
    await session.bindExtensions({ mode: "rpc", commandContextActions: { waitForIdle: () => session.waitForIdle() },
      uiContext: { notify() {}, setStatus() {} } });

    const active = session.prompt("/goal Draft the original report");
    await entered.promise;
    let next;
    try {
      await session[queue](revoke);
      // Only the ordering relative to clear changes; the restriction spans both goals.
      if (drain) {
        release.resolve();
        await delivered.promise;
      }
      if (end === "clear") await session.prompt("/goal clear");
      else {
        const stop = end === "abort" ? session.abort() : undefined;
        cancel.resolve();
        await Promise.all([active, stop]);
        await session.waitForIdle();
        const count = decisions.length;
        await session.prompt("/goal");
        assert.equal(decisions.length, count);
      }
      next = session.prompt("/goal " + updated);
    } finally {
      release.resolve();
      cancel.resolve();
      await Promise.all([active, next]);
      await session.waitForIdle();
    }
    if (compact) {
      assert.ok(cut);
      assert.deepEqual(decisions[0], { current: true, revoked: true });
    }
    assert.equal(existsSync(join(dir, "report.txt")), false, "wrote after revocation: " + JSON.stringify(decisions));
    assert.ok(session.messages.some(m => m.role === "assistant" &&
      m.content.some(block => block.type === "text" && block.text.includes(preview))));
  });
}

for (const kind of ["visible", "archived", "oversized", "hidden", "edited", "branch"]) {
  test("cross-goal replay honors the new goal's starting context: " + kind, async t => {
    const dir = mkdtempSync(join(import.meta.dirname, "sandbox-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const fake = createFauxCore({});
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const correction = kind === "oversized" ? "large-only-" + "x".repeat(60000) : revoke;
    const seen = [];
    const first = async () => { entered.resolve(); await release.promise; return reply("Working"); };
    const inspect = context => {
      seen.push(JSON.stringify(context.messages));
      return reply("Goal met: preview");
    };
    fake.setResponses([first, reply("Goal stopped: as requested"), reply("Hi"), inspect, inspect]);
    const session = await open(dir, [], [goal], { fake, tools: [] });
    t.after(() => session.dispose());
    const manager = session.sessionManager;
    await session.bindExtensions({ commandContextActions: { waitForIdle: () => session.waitForIdle() } });
    const a = session.prompt("/goal A-only-task");
    await entered.promise;
    try { await session.steer(correction); }
    finally { release.resolve(); await a; await session.waitForIdle(); }
    const entry = manager.getBranch().find(e => e.type === "message" && e.message.role === "user");
    assert.ok(entry);
    await session.prompt("idle-private-chat");
    await session.waitForIdle();
    if (kind === "archived" || kind === "oversized") manager.appendCompaction("new context", null, 50000);
    else if (kind === "branch") manager.branch(entry.parentId);
    if (kind === "hidden") manager.appendContextEdit(entry.id, null);
    if (kind === "edited") manager.appendContextEdit(entry.id, { content: "changed instruction" });
    session.refreshContext();
    let cut = false;
    const offs = session.subscribe(event => {
      if (event.type !== "message_end" || event.message.role !== "assistant" || cut) return;
      cut = true;
      manager.appendCompaction("brief", null, 50000);
    });
    try { await session.prompt("/goal B-only-task"); await session.waitForIdle(); }
    finally { offs(); }
    assert.equal(seen.length, 2);
    assert.ok(seen[1].includes("B-only-task"));
    assert.ok(!seen[1].includes("A-only-task") && !seen[1].includes("idle-private-chat"));
    assert.equal(seen[1].includes(correction), kind === "visible");
    assert.equal(seen[1].includes("changed instruction"), kind === "edited");
  });
}
