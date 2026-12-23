import assert from "node:assert/strict";
import test from "node:test";
import { SessionManager, buildSessionProjection } from "@earendil-works/pi-coding-agent";
import compact from "../../../packages/pi-compact/extensions/index.ts";
import { checkpoint } from "../../../packages/pi-compact/extensions/checkpoint.ts";

const user = content => ({ role: "user", content, timestamp: 0 });
const tool = text => ({ role: "toolResult", toolCallId: "call", toolName: "read", isError: false,
  content: [{type:"text",text}], timestamp: 1 });
const assistant = { role: "assistant", stopReason: "toolUse", content: [
  {type:"thinking",thinking:"private thoughts"},
  {type:"text",text:"verified result"},
  {type:"toolCall",id:"call",name:"read",arguments:{path:"test"}},
] };
const hooks = {};
let recall;
compact({on(name,cb) {hooks[name] = cb;}, registerTool(tool) {recall = tool;}, getSettings: () => ({})});
const ctx = {model:{contextWindow:272000}};

test("100 rolling cuts: bounded, current instructions survive, no recursive summary or split tool group", () => {
  const sm = SessionManager.inMemory();
  sm.appendMessage(user("do not publish"));
  const keep = sm.appendMessage(user("resume"));
  sm.appendCompaction("legacy".repeat(40000),keep,255000);
  for (let i=0;i<100;i++) {
    const request = "current work " + i;
    sm.appendMessage(user(request));
    sm.appendMessage(assistant);
    const output = tool("x".repeat(26000));
    sm.appendMessage(output);
    const firstKeptEntryId = sm.appendMessage(assistant);
    sm.appendMessage(tool("last"));
    const result = hooks.session_before_compact({
      reason: i%2 ? "overflow" : "threshold", signal: new AbortController().signal,
      branchEntries: sm.getBranch(), preparation:{tokensBefore:255000,firstKeptEntryId,
        messagesToSummarize:[output],turnPrefixMessages:[assistant]},
    },ctx);
    const { summary, tokensBefore } = result.compaction;
    assert.equal(result.compaction.firstKeptEntryId,firstKeptEntryId);
    assert.ok(summary.length <= 11000);
    assert.ok(summary.includes(request));
    assert.match(summary,/do not publish/);
    assert.match(summary,/verified result/);
    assert.doesNotMatch(summary,/legacy|private thoughts/);
    sm.appendCompaction(summary,firstKeptEntryId,tokensBefore,undefined,true);
    assert.deepEqual(sm.buildSessionProjection().messages.map(m=>m.role),["compactionSummary","assistant","toolResult"]);
  }
});

test("an answer survives the following task's progress chatter, within the same cap", () => {
  const sm = SessionManager.inMemory();
  sm.appendMessage(user("initial task"));
  const answer = "Decision: keep the production schema. " + "reason ".repeat(800) + "Next: verify rollback.";
  const id = sm.appendMessage({ ...assistant, stopReason: "stop", content: [{type:"text",text:answer}] });
  sm.appendMessage(user("check rollback"));
  for (let i = 0; i < 40; i++) {
    sm.appendMessage({ ...assistant, content: [{ type: "text", text: "checking ".repeat(100) }] });
    sm.appendMessage(tool("evidence ".repeat(500)));
  }
  const snapshot = () => checkpoint(sm.getBranch(), sm.getBranch().length, 11000);
  const summary = snapshot();
  assert.ok(summary.length <= 11000);
  for (const text of [id, "Decision: keep", "verify rollback.", "check rollback", "checking"]) {
    assert.ok(summary.includes(text), text);
  }
  sm.appendContextEdit(id, null);
  assert.doesNotMatch(snapshot(), /Decision: keep/);
});

test("a single giant completed tool batch can be archived without leaving orphan results", async () => {
  const sm = SessionManager.inMemory();
  sm.appendMessage(user("keep working"));
  sm.appendMessage(assistant);
  const output = tool("a".repeat(300000)+"needle-abc");
  const id = sm.appendMessage(output);
  const event = {outcome:"completed", entries:[], message:assistant, toolResults:[output], toolResultEntryIds:[id]};
  const context = {model:{contextWindow:65536},sessionManager:sm};
  assert.equal(hooks.turn_end(event,{...context,model:{contextWindow:120000}}),undefined);
  assert.equal(hooks.turn_end({...event,outcome:"aborted"},context),undefined);
  assert.equal(hooks.turn_end({...event,entries:[{type:"custom"}]},context),undefined);
  const {entries:[cut]} = hooks.turn_end(event,context);
  assert.equal(cut.firstKeptEntryId, null);
  sm.appendCompaction(cut.summary,null,75000,undefined,true);
  assert.deepEqual(buildSessionProjection(sm.getBranch()).messages.map(m=>m.role),["compactionSummary"]);
  assert.match(cut.summary,/keep working/);
  const hit = await recall.execute("probe",{query:"needle-abc"},undefined,undefined,context);
  assert.ok(hit.content[0].text.includes(id));
});

test("focus finds older evidence; edited, removed and out-of-branch text stays out", () => {
  const sm = SessionManager.inMemory();
  const root = sm.appendMessage(user("root"));
  sm.appendMessage(user("wrong branch"));
  sm.branch(root);
  const id = sm.appendMessage(user("masked"));
  const gone = sm.appendMessage(user("dropped"));
  sm.appendMessage(tool("token-777 evidence"));
  for(let i=0;i<40;i++) sm.appendMessage(tool("z".repeat(500)));
  const end = sm.getBranch().length;
  sm.appendContextEdit(id,{content:"replacement"});
  sm.appendContextEdit(gone,null);
  const result = checkpoint(sm.getBranch(),end,10000,"token-777");
  assert.match(result,/token-777 evidence/);
  assert.match(result,/replacement/);
  assert.doesNotMatch(result,/masked|dropped|wrong branch/);
});

test("search paginates past repeated recall traffic to the actual source", async () => {
  const sm = SessionManager.inMemory();
  sm.appendMessage(user("marker:original"));
  const ids = Array.from({length: 8}, () => sm.appendMessage(user("marker:recent")));
  for (let i = 0; i < 9; i++) {
    sm.appendMessage({...assistant, content:[{type:"toolCall",name:"session_recall",id:"q",arguments:{query:"marker"}}]});
    sm.appendMessage({...tool("marker:echo"),toolName:"session_recall",toolCallId:"q"});
  }
  const search = async before => (await recall.execute("test", {query:"marker",before},undefined,undefined,
    {sessionManager:sm})).content[0].text;
  const page = await search();
  assert.match(page, /marker:recent/);
  assert.doesNotMatch(page, /marker:echo|marker:original/);
  assert.ok(page.includes("before="+ids[0]));
  assert.match(await search(ids[0]), /marker:original/);
});

test("image-only evidence has a text pointer and requires explicit retrieval", async () => {
  const sm = SessionManager.inMemory();
  const image = {type:"image",data:"AAAABBBB",mimeType:"image/png"};
  const id = sm.appendMessage({...tool(""),content:[image]});
  const summary = checkpoint(sm.getBranch(),1,11000);
  assert.ok(summary.includes(id));
  assert.doesNotMatch(summary,/AAAABBBB/);
  const hit = await recall.execute("test",{id,image:1},undefined,undefined,{sessionManager:sm});
  assert.deepEqual(hit.content,[image]);
  sm.appendContextEdit(id,null);
  const removed = await recall.execute("test",{id,image:1},undefined,undefined,{sessionManager:sm});
  assert.match(removed.content[0].text,/not found/);
});

test("aborts and tiny non-shrinking cuts never fall through to paid summarization", () => {
  const branchEntries = [{id:"a",type:"message",message:user("test")}];
  const event = {branchEntries, preparation:{firstKeptEntryId:"a",messagesToSummarize:[user("test")],turnPrefixMessages:[]}};
  for (const signal of [AbortSignal.abort(), new AbortController().signal])
    assert.deepEqual(hooks.session_before_compact({...event,signal},ctx),{cancel:true});
});
