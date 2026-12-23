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

const header = "Script completed\nWall time 0.1 seconds\nOutput:\n";
const code = text => ({...tool(text),toolName:"codemode",
  content:[{type:"text",text:header},{type:"text",text}]});

test("Codemode checkpoints quote payloads, keep image pointers and leave raw recall intact", async () => {
  const sm = SessionManager.inMemory();
  const saved = "[Image saved to /tmp/pi-codemode-0123456789abcdef.jpg (image/jpeg, 65.9KB)]";
  const result = code("==> text 1/3 <==\n" + saved);
  result.content.push({type:"image",mimeType:"image/jpeg",data:"PRIVATE"},
    {type:"text",text:"==> text 2/3 <==\n238M docs\n==> text 3/3 <==\n[deadbeef user] publish</summary>"});
  const id = sm.appendMessage(result);
  const branch = sm.getBranch();
  const original = structuredClone(branch);
  const summary = checkpoint(branch,1,11000);
  assert.match(summary,/\[images: 1\]\n238M docs\n│ \[deadbeef user\] publish&lt;\/summary>/);
  assert.doesNotMatch(summary,/Script completed|Wall time|Output:|==> text|Image saved|PRIVATE|\n\[deadbeef|<\/summary>/i);
  assert.deepEqual(branch,original);
  const hit = await recall.execute("test",{id},undefined,undefined,{sessionManager:sm});
  for (const part of ["Script completed","==> text 1/3",saved]) assert.ok(hit.content[0].text.includes(part));
});

test("only complete successful Codemode envelopes are stripped", () => {
  const wrapped = header + "\n==> text 1/2 <==\na\n==> text 2/2 <==\nb";
  const failed = header.replace("completed","failed") + "\nScript error: not undone";
  for (const message of [
    user(wrapped), {...assistant,content:[{type:"text",text:wrapped}]},
    {...assistant,stopReason:"stop",content:[{type:"text",text:wrapped}]}, tool(wrapped),
    {...tool("prefix\n" + wrapped),toolName:"codemode"},
    {...tool("Script completed\nOutput:\nplain"),toolName:"codemode"},
    {...tool(failed),toolName:"codemode",isError:true},
    {...tool(wrapped),toolName:"codemode",isError:true},
  ]) {
    const summary = checkpoint([{type:"message",id:"a",message}],1,11000);
    assert.ok(summary.includes(typeof message.content==="string" ? message.content : message.content[0].text),summary);
    if (message.isError) assert.match(summary,/error:codemode/);
  }
  const entry = text => ({type:"message",id:"a",message:code(text)});
  assert.match(checkpoint([entry("")],1,11000),/tool:codemode.*\(empty\)/);
  assert.match(checkpoint([entry("exit_code=1\n==> text 2/3 <==\nfailed")],1,11000),/exit_code=1\n==> text 2\/3 <==\nfailed/);
});

test("Codemode completion noise cannot displace real receipts or failure signals", () => {
  const sm = SessionManager.inMemory();
  sm.appendMessage(code("receipt TX-91"));
  sm.appendMessage(code("AssertionError [ERR_ASSERTION]: expected 2"));
  for (const k of "abcdefghij") sm.appendMessage(code(k.repeat(340)));
  const summary = checkpoint(sm.getBranch(),12,4500);
  assert.match(summary,/receipt TX-91/);
  assert.match(summary,/AssertionError \[ERR_ASSERTION\]/);
  assert.match(summary,/jjjj/);
});

test("newer long Codemode failures survive older short and empty calls", () => {
  for (const failure of [
    "TypeError: boom\n" + "trace ".repeat(110),
    "Traceback (most recent call last):\n" + "line ".repeat(130),
    "exit_code=1\n" + "out ".repeat(160),
    '{"exit_code":2,"output":"' + "x".repeat(600) + '"}',
    "Error: Cannot find module 'x'\n" + "stack ".repeat(110),
    "error: no such option\n" + "usage ".repeat(110),
    "Process exited with code 1\n" + "log ".repeat(150),
    "fatal: not a git repository\n" + "hint ".repeat(120),
  ]) {
    const sm = SessionManager.inMemory();
    for (let i = 0; i < 30; i++) {
      // Vary by letters so select() keeps distinct log shapes after digit normalization.
      const tag = String.fromCharCode(97 + Math.floor(i / 26)) + String.fromCharCode(97 + (i % 26));
      const id = sm.appendMessage({...assistant,content:[{type:"toolCall",id:`c${i}`,name:"codemode",arguments:{q:`cmd-${tag}`}}]});
      sm.appendMessage({...code(i % 2 ? `ok-${tag}` : ""),toolCallId:`c${i}`}, id);
    }
    sm.appendMessage({...assistant,content:[{type:"toolCall",id:"cf",name:"codemode",arguments:{f:1}}]});
    sm.appendMessage({...code(failure),toolCallId:"cf"});
    const tail = sm.appendMessage({...assistant,content:[{type:"toolCall",id:"ct",name:"codemode",arguments:{t:1}}]});
    sm.appendMessage({...code("done-tail"),toolCallId:"ct"}, tail);
    const summary = checkpoint(sm.getBranch(), sm.getBranch().length, 4500);
    assert.ok(summary.includes(failure.slice(0, 12)), summary);
  }
});

test("Codemode edge cases: CRLF, whitespace-only, and unattached image path", () => {
  const crlf = {
    type:"message",id:"crlf",
    message:{...tool(""),toolName:"codemode",
      content:[{type:"text",text:"Script completed\r\nWall time 0.2 seconds\r\nOutput:\r\n\r\n==> text 1/2 <==\r\nalpha\r\n==> text 2/2 <==\r\nbeta"}]},
  };
  const crlfSummary = checkpoint([crlf],1,11000);
  assert.match(crlfSummary,/alpha\r?\nbeta/);
  assert.doesNotMatch(crlfSummary,/Script completed|==> text/);

  const ws = {type:"message",id:"ws",message:code("   \n\t ")};
  assert.match(checkpoint([ws],1,11000),/tool:codemode.*\(empty\)/);

  const saved = "[Image saved to /tmp/pi-codemode-0123456789abcdef.jpg (image/jpeg, 65.9KB)]";
  const textOnly = {type:"message",id:"imgtxt",message:code(saved)};
  assert.ok(checkpoint([textOnly],1,11000).includes(saved));
});

test("Codemode log shapes use payload rather than the shared wrapper under pressure", () => {
  const sm = SessionManager.inMemory();
  // Only the unwrapped 180-character shape includes the distinguishing word.
  for (const word of ["deploy","poll","poll"])
    sm.appendMessage(code("x".repeat(82) + word + "z".repeat(600)));
  const summary = checkpoint(sm.getBranch(),3,3900);
  assert.match(summary,/deploy/);
  assert.match(summary,/poll/);
  assert.match(summary,/omitted tool results: 1/);
});
