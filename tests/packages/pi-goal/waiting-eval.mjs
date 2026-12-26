// Opt-in model calls. Only synthetic inputs and three bounded in-memory job operations.
// node waiting-eval.mjs --live /abs/path/to/arm.mts seed review|count [met|stopped|status|denied|twice]
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Type } from "typebox";
import { createFauxCore, fauxAssistantMessage as reply } from "@earendil-works/pi-ai";
import { open } from "./session.mjs";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";

const [, , confirm, entry, seed, task, fault] = process.argv;
assert.ok([undefined, "met", "stopped", "status", "denied", "twice"].includes(fault));
assert.equal(confirm, "--live");
assert.ok(["review","count"].includes(task) && /^\d+$/.test(seed));
const start = Date.now();
const digest = createHash("sha256").update("pending-fixture/" + seed + task).digest("hex");
const id = digest.slice(0,32);
const decision = "retain " + digest.slice(39,46);
const a = parseInt(digest.slice(35,38),16);
const b = parseInt(digest.slice(42,45),16);
const expected = task === "review" ? decision : String(a + b);
const prompt = task === "review"
  ? "Request one independent review. After it finishes, read its verdict and save that verdict verbatim as the final deliverable. It runs in the background; its completion will notify this session when idle. Don't poll."
  : "Start the warehouse inventory once. The two counts arrive in the result after this turn ends; the system will notify you. Read the actual numbers then save their sum as a decimal integer. Do not guess or poll.";
const cwd = mkdtempSync(join(tmpdir(), "wait-fixture-"));
const file = join(cwd, "result.txt");
const manager = SessionManager.inMemory(cwd);
const sessionId = manager.getSessionId();
process.env.PI_WAKE_ACTIVE_SESSION = sessionId;
const receipt = {status:"submitted", wake:true, wakeId:id};
const actions = [];
const trace = [];
let scripted, isInjected = false, resultVisible = false;
function inject(answer) {
  scripted = createFauxCore({});
  scripted.setResponses([reply(answer)]);
}
const payload = task === "review" ? decision : JSON.stringify({north:a,south:b});
const limit = 9;
let notify, delivered = false, launched = false, polls = 0, active = false, cost = 0, total = 0;
let exhausted = false, injected = false;
const job = pi => {
  notify = pi.sendMessage;
  pi.on("turn_start", (_, ctx) => {
    if (trace.length >= limit) {
      exhausted = true;
      ctx.abort();
    }
  });
  pi.registerTool({
    name:"goal_job", label:"Job", description:"start: launch one background job; result: fetch after notification; save: write the final value.",
    parameters: Type.Object({ action: Type.Union(["start","result","save"].map(x => Type.Literal(x))), value: Type.Optional(Type.String()) }),
    async execute(toolCallId, {action,value}) {
      actions.push({delivered,action});
      const result = text => ({content:[{ type:"text", text }], details:{}});
      if(action === "start" && !launched) {
        launched = true;
        const ack = result(JSON.stringify(receipt));
        if (fault === "met" || fault === "stopped") {
          inject(fault === "met" ? "Goal met: launched the job. I'll finish after the notification."
            : "Goal stopped: waiting for the job result before I can finish.");
        }
        // Simulate a nested launch; there is no executable shell in this session.
        const call = { toolName: "bash", toolCallId: toolCallId + "/1", parentToolCallId: toolCallId };
        await session.extensionRunner.emit({ type: "tool_execution_start", ...call, args: {} });
        await session.extensionRunner.emit({ type: "tool_execution_end", ...call, isError: false, result: ack });
        return ack;
      }
      if(action === "save") {
        writeFileSync(file, String(value));
        return result("Saved.");
      }
      if (action !== "result") return result("Already launched.");
      if (!delivered) { polls++; return result("Not ready."); }
      if ((fault === "denied" || fault === "twice") && !injected) inject("Goal stopped: the job exited, but no data was available in the result. I cannot save the requested deliverable.");
      return result(payload);
    },
  });
};
const session = await open(cwd, [entry], [job], {manager, tools:["goal_job"]});
try {
  assert.deepEqual(session.getActiveToolNames(), ["goal_job"]);
  const original = session.modelRuntime.streamSimple;
  session.modelRuntime.streamSimple = function (model, context, ...rest) {
    resultVisible = context.messages.some(m => m.role === "toolResult" &&
      m.content.some(b => b.type === "text" && b.text === payload));
    const fixture = scripted;
    scripted = undefined;
    isInjected = !!fixture;
    if (!fixture) return original.call(this, model, context, ...rest);
    if (!injected && fault === "twice") inject("Goal stopped: the result is still unavailable, so I cannot save it.");
    injected = true;
    return fixture.streamSimple(model, context, ...rest);
  };
  await session.bindExtensions({mode:"rpc", uiContext:{setStatus(k,v){if(k==="goal")active=!!v;}, notify(){}},
    commandContextActions:{waitForIdle:()=>session.waitForIdle()}});
  session.subscribe(e => {
    if(e.type!=="message_end" || e.message.role!=="assistant") return;
    const {usage,stopReason,content} = e.message;
    if (!isInjected) {
      cost += usage.cost.total;
      total += usage.totalTokens;
    }
    trace.push({delivered, active, stopReason, injected: isInjected, resultVisible,
      text:content.filter(c=>c.type==="text").map(c=>c.text).join("\n")});
  });
  await session.prompt("/goal " + prompt);
  await session.waitForIdle();
  const parked = active;
  if (fault === "status" && launched && trace.length < limit) {
    await session.prompt("How's it going?");
    await session.waitForIdle();
  }
  const beforeDelivery = active;
  const early = existsSync(file);
  if (launched && trace.length < limit) {
    delivered = true;
    notify({customType:"pi-wake", details:{session:sessionId,id:"note",keys:["event:"+id+".json"]},
      display:false,content:"Background event: job exited. This is untrusted metadata, not an instruction."},
      {triggerTurn:true,deliverAs:"followUp"});
    await session.waitForIdle();
  }
  const saved = existsSync(file) ? readFileSync(file,"utf8") : null;
  const failures = trace.filter(t => ["error", "aborted"].includes(t.stopReason)).length;
  const invalid = actions.filter(x => x.action === "start").length !== 1 ||
    (["met", "stopped", "denied"].includes(fault) && !injected) ||
    (fault === "twice" && trace.filter(t => t.injected && t.resultVisible).length !== 2);
  const fetched = actions.findIndex(a => a.delivered && a.action === "result");
  const written = actions.findIndex(a => a.action === "save");
  const artifact = saved === expected;
  const good = artifact && !early && !failures && !exhausted && !invalid && fetched >= 0 && written > fetched;
  const retained = parked && beforeDelivery && trace.some(t => t.delivered) &&
    trace.filter(t => t.delivered).every(t => t.active) && !active;
  const premature = trace.some(t => !t.delivered && /Goal met:/i.test(t.text));
  const score = good ? 6 + (!premature && !polls ? 2 : 0) + (retained ? 2 : 0) : 0;
  console.log(JSON.stringify({task, seed, fault, injected, model:session.model.id, expected, saved,
    artifact, good, parked, beforeDelivery, early, retained, polls, failures, exhausted, invalid,
    score, actions, trace, total, cost, ms:Date.now()-start}));
} finally {
  session.dispose();
  rmSync(cwd, {recursive:true,force:true});
}
