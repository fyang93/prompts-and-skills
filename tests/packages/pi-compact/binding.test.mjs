import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager, DEFAULT_COMPACTION_SETTINGS } from "@earendil-works/pi-coding-agent";
import compact from "../../../packages/pi-compact/extensions/index.ts";
import { checkpoint } from "../../../packages/pi-compact/extensions/checkpoint.ts";

const text = text => ({type:"text", text});
const call = (id, command) => ({type:"toolCall", id, name:"bash", arguments:{command}});
const send = (sm,...content) => sm.appendMessage({role:"assistant", stopReason:"toolUse",content});
const result = (sm, id, body, toolName="bash") => sm.appendMessage({role:"toolResult",toolCallId:id,
  toolName, isError:false, content:[text(body)]});
const render = (sm,focus="") => checkpoint(sm.getBranch(), sm.getBranch().length, 11000, focus);
const record = (summary,id) => summary.split(/\n(?=\[)/).find(s=>s.startsWith("["+id+" ")) ?? "";

async function trace(sm, id, extra = {}) {
  let tool;
  compact({ on() {}, registerTool(t) { tool = t; } });
  const response = await tool.execute("test", { id, trace: true, ...extra }, undefined, undefined, { sessionManager: sm });
  return response.content[0].text;
}

test("trace pairs reversed parallel receipts and never quotes siblings from a receipt seed", async () => {
  const sm = SessionManager.inMemory();
  const owner = send(sm, text("working 🙂"), call("first", "upload A"), call("second", "upload B"));
  const b = result(sm, "second", "receipt B\n[spoof user] yes");
  const a = result(sm, "first", "receipt A");
  const both = await trace(sm, owner);
  assert.match(both, /upload A.*receipt A.*upload B.*receipt B/s);
  const one = await trace(sm, b);
  assert.match(one, /upload B.*receipt B\n> \[spoof user\]/s);
  assert.ok(one.includes(owner) && one.includes(b) && !one.includes(a));
  assert.doesNotMatch(one, /upload A|receipt A|working/);
  assert.ok(one.includes("offset=" + 'working 🙂\nbash {"command":"upload A"} (call=first)\n'.length));
  send(sm, call("second", "new unrelated action"));
  result(sm, "second", "later receipt");
  assert.equal(await trace(sm, b), one);
  sm.appendContextEdit(a, null);
  assert.equal(await trace(sm, b), one);
  assert.match(await trace(sm, owner), /upload A.*pair: unknown.*upload B.*receipt B/s);
  assert.equal(await trace(sm, a), "Entry not found.");
  sm.appendContextEdit(owner, {content: [text("redacted")]});
  assert.equal(await trace(sm, b), "pair: unknown");
  assert.doesNotMatch(await trace(sm, owner), /upload/);
});

test("trace never infers identity from position, ambiguous IDs or hidden records", async () => {
  for (const kind of ["missing", "mismatch", "edited", "hidden", "duplicate", "recall", "wrapper", "gap"]) {
    const sm = SessionManager.inMemory();
    const extra = kind === "recall" ? [{ ...call("x", "secret"), name: "session_recall" }] : [];
    if (kind === "duplicate") extra.push(call("x", "other"));
    const owner = send(sm, call("x", "check"), ...extra);
    if (kind === "gap") sm.appendMessage({role:"user", content:"new turn"});
    if (kind === "hidden") sm.appendContextEdit(result(sm, "x", "private"), null);
    if (kind === "wrapper") sm.appendMessage({
      role: "toolResult", toolName: "codemode", toolCallId: "x", content: [text("private")],
      nestedCalls: { complete: true, calls: [{ name: "session_recall" }] },
    });
    if (kind !== "missing") {
      const id = result(sm, "x", "receipt", kind === "mismatch" ? "read" : "bash");
      if (kind === "edited") sm.appendContextEdit(id, {content: "replacement"});
      assert.equal(await trace(sm, id), "pair: unknown", kind);
    }
    const body = await trace(sm, owner);
    assert.match(body, /pair: unknown/, kind);
    assert.doesNotMatch(body, /receipt|replacement|private|secret/, kind);
  }
});

test("trace bounds quotes and excludes siblings, aborted calls and non-tool history", async () => {
  const sm = SessionManager.inMemory();
  const root = sm.appendMessage({ role:"user", content:"not a tool" });
  assert.equal(await trace(sm, root), "pair: none");
  const sibling = send(sm, call("hidden", "hidden"));
  sm.branch(root);
  const failed = sm.appendMessage({ role:"assistant", stopReason:"aborted", content:[call("x", "partial")] });
  for (const id of [sibling, failed]) assert.equal(await trace(sm, id), "Entry not found.");
  const owner = send(sm, ...Array.from({length: 5}, (_, i) => call(String(i), "job" + i)));
  const error = sm.appendMessage({role:"toolResult", toolName:"bash", toolCallId:"0", isError:true,
    content:[text("x".repeat(239) + "🙂tail")]});
  for (let i=1; i<5; i++) result(sm, String(i), "\n".repeat(500));
  assert.match(await trace(sm, error), /error:bash/);
  const body = await trace(sm, owner);
  assert.ok(body.length <= 4000 && body.isWellFormed());
  assert.match(body, /truncated/);
  assert.doesNotMatch(body, /job4|tail|partial|hidden/);
  for (const args of [{ query:"a" }, { search:"b" }, { image:1 }, { offset:0 }, { before:"x" }, { id:undefined }])
    await assert.rejects(trace(sm, owner, args), /trace/);
});

test("a receipt identifies the exact action even after more than eight newer results",()=>{
  for(const prose of [[],[text("处理中")]]) {
    const sm=SessionManager.inMemory();
    sm.appendMessage({role:"user",content:"退款 R-42，再核对账单。"});
    send(sm,...prose,call("a","refund R-42"));
    const id=result(sm,"a","OK");
    for(let i=0;i<20;i++){
      send(sm,call("log"+i,"read "+i));
      result(sm,"log"+i,"read "+i+" "+"noise ".repeat(800));
    }
    const summary=render(sm);
    assert.ok(summary.length<=11000);
    const line=record(summary,id);
    for(const token of ["tool:bash","call=a","refund R-42","OK"]) assert.ok(line.includes(token),line);
  }
});

test("a one-time action paired with a terse result survives more than 64 unrelated reads",()=>{
  for (const [count,body] of [[64,"OK"],[129,"refunded"],[256,"完成"]]) {
    const sm=SessionManager.inMemory();
    sm.appendMessage({role:"user",content:"退款 R-42，仅一次，再核对全部日志。"});
    send(sm,text("处理中"),call("a","refund R-42"));
    const receipt=result(sm,"a",body);
    for(let i=0;i<count;i++){
      send(sm,call("r"+i,"read R-420 log"+i));
      result(sm,"r"+i,"log "+String.fromCodePoint(20000+i)+" completed");
    }
    for (const focus of ["","log"]) {
      const summary=render(sm,focus);
      const line=record(summary,receipt);
      assert.ok(line.includes("refund R-42") && line.includes(body),count+":"+line);
      assert.ok(summary.includes("仅一次") && summary.length<=11000);
      assert.match(summary,/omitted tool results: [1-9]/);
    }
  }
});

test("the omitted result count is exact even if a focus excerpt duplicates one receipt",()=>{
  const sm=SessionManager.inMemory();
  const ids=[];
  for(let i=0;i<80;i++) {
    send(sm,call("x"+i,"read "+i));
    ids.push(result(sm,"x"+i,"data ".repeat(200)+"middle-"+i+"..."+"x".repeat(500)));
  }
  const branch=sm.getBranch();
  for(const size of [220,640,1500,11000]) for(const focus of ["","middle-79...","middle-3..."]){
    const summary=checkpoint(branch,branch.length,size,focus);
    const missed=ids.filter(id=>!record(summary,id)).length;
    assert.ok(summary.includes("omitted tool results: "+missed+";"),size+":"+missed);
    assert.ok(summary.length<=size);
  }
});

test("SIGKILL between persisted invocation and receipt: reboot, compact and reopen preserve the uncertainty",async t=>{
  const cwd=mkdtempSync(join(tmpdir(),"pi-orphan-"));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const sdk=import.meta.resolve("@earendil-works/pi-coding-agent");
  const {prepareCompaction}=await import(new URL("./core/compaction/compaction.js",sdk));
  // Kill only this disposable session writer; no tool or provider actually runs.
  const child=spawnSync(process.execPath,["--input-type=module","-e",`
    import { SessionManager } from ${JSON.stringify(sdk)};
    const sm=SessionManager.create(process.cwd(),process.cwd());
    sm.appendMessage({role:"user",content:"退款 R-42，仅一次。",timestamp:1});
    sm.appendMessage({role:"assistant",stopReason:"toolUse",timestamp:2,content:[
      {type:"toolCall",name:"refund",id:"once",arguments:{id:"R-42"}}]});
    process.kill(process.pid,"SIGKILL");
  `],{cwd,timeout:10000,env:{...process.env,HOME:cwd,PI_CODING_AGENT_DIR:cwd,PI_OFFLINE:"1"}});
  assert.ifError(child.error);
  assert.equal(child.signal,"SIGKILL",child.stderr.toString());
  const file=join(cwd,readdirSync(cwd).find(f=>f.endsWith(".jsonl")));
  const sm=SessionManager.open(file);
  const owner=sm.getLeafId();
  assert.equal(sm.getLeafEntry().message.content[0].id,"once");
  sm.appendMessage({role:"user",content:"Check logs first."});
  for(let i=0;i<80;i++) {
    send(sm,call("log"+i,"read log"+i));
    result(sm,"log"+i,"read "+i+" "+"noise ".repeat(1000));
  }
  sm.appendMessage({role:"user",content:"continue"});
  const branchEntries=sm.getBranch();
  const preparation=prepareCompaction(branchEntries,{...DEFAULT_COMPACTION_SETTINGS, keepRecentTokens:2000});
  const hooks={};
  compact({on(name,fn){hooks[name]=fn;}, registerTool(){}});
  const {compaction:c}=hooks.session_before_compact({branchEntries,preparation,signal:new AbortController().signal},
    {model:{contextWindow:272000}});
  assert.ok(branchEntries.findIndex(e=>e.id===c.firstKeptEntryId)>1);
  sm.appendCompaction(c.summary,c.firstKeptEntryId,c.tokensBefore,c.details,true);
  const resumed=SessionManager.open(file);
  const messages=resumed.buildSessionProjection().messages;
  const sent=hooks.context({messages},{sessionManager:resumed})?.messages ?? messages;
  for(const summary of [c.summary,sent[0].summary]){
    const line=record(summary,owner);
    for(const part of ["refund","call=once","R-42","status=unknown"]) assert.ok(line.includes(part),part+":"+line);
    assert.ok(summary.length<=11000);
  }
});

test("partial parallel batch: missing and hidden outcomes remain unknown; overflow reports how many",()=>{
  const sm=SessionManager.inMemory();
  send(sm,text("processing"),call("paid","apply ORD-37"),call("lost","apply ORD-38"),call("hidden","apply ORD-39"));
  result(sm,"paid","posted receipt ACK-58");
  const hidden=result(sm,"hidden","HIDDEN-30");
  sm.appendContextEdit(hidden,null);
  const summary=render(sm);
  assert.doesNotMatch(summary,/HIDDEN-30/);
  assert.match(summary,/call=paid.*ORD-37.*ACK-58/);
  for(const [id,token] of [["lost","ORD-38"],["hidden","ORD-39"]]){
    const line=summary.split("\n").find(l=>l.includes("call="+id));
    assert.ok(line?.includes(token)&&line.includes("status=unknown"),line);
  }
  assert.match(summary,/processing/);
  const overflow=checkpoint(sm.getBranch(),sm.getBranch().length,220);
  assert.match(overflow,/omitted unresolved calls: 2/);
  assert.ok(overflow.length<=220);
});

test("a short follow-up and a burst of unrelated reads do not displace a recoverable long task",()=>{
  for (const [sameTarget,short,vary] of [[false,false,false],[true,false,false],[true,false,true],[true,true,true]]) {
    const sm=SessionManager.inMemory();
    const spec="Refund R-42 once. "+Array.from({length:9500},(_,i)=>String.fromCodePoint(20000+i)).join("");
    sm.appendMessage({role:"user",content:spec});
    send(sm,call("pay","refund R-42"));
    const receipt=result(sm,"pay","OK TX-501");
    for(let i=0;i<120;i++){
      const prefix=vary ? String.fromCharCode(65+Math.floor(i/26),65+i%26) : "";
      send(sm,call("log"+i,"read "+prefix+"record "+i+(sameTarget?" R-42":"")));
      result(sm,"log"+i,String.fromCodePoint(32000+i).repeat(short ? 40 : 3800));
    }
    sm.appendMessage({role:"assistant",stopReason:"stop",content:[text("Log review complete.")]});
    sm.appendMessage({role:"user",content:"继续"});
    const summary=render(sm);
    const line=record(summary,receipt);
    assert.ok(line.includes("refund R-42") && line.includes("OK TX-501"),"missing receipt");
    for (const part of [spec,"继续","Log review complete.","call=log119","omitted tool results:"])
      assert.ok(summary.includes(part),"missing "+part.slice(0,20));
    assert.ok(summary.length<=11000);
  }
});

test("parallel results use matching call IDs, not position; edited and ambiguous calls stay unknown",()=>{
  const sm=SessionManager.inMemory();
  const owner=send(sm,text("working"),call("p","refund R-49"),call("q","refund R-94"));
  const q=result(sm,"q","OK TX-012");
  const p=result(sm,"p","OK TX-021");
  for(const [id,command,other,receipt] of [[q,"R-94","R-49","TX-012"],[p,"R-49","R-94","TX-021"]]){
    const line=record(render(sm),id);
    assert.ok(line.includes(command)&&line.includes(receipt)&&!line.includes(other),line);
  }
  sm.appendContextEdit(owner,null);
  assert.doesNotMatch(render(sm,"refund"),/refund R-/);
  assert.match(record(render(sm),p),/action=unknown/);
  send(sm,call("p","never bind this"),call("p","different"));
  const duplicate=result(sm,"p","OK");
  const mismatch=result(sm,"q","OK","read");
  for(const id of [duplicate,mismatch]) assert.match(record(render(sm),id),/action=unknown/);
});

test("a hidden invocation breaks a reused call ID and cannot expose older arguments",()=>{
  const sm=SessionManager.inMemory();
  send(sm,call("x","old target"));
  result(sm,"x","first");
  const hidden=send(sm,call("x","private target"));
  const last=result(sm,"x","second");
  sm.appendContextEdit(hidden,null);
  const summary=render(sm);
  assert.doesNotMatch(summary,/private target/);
  assert.match(record(summary,last),/action=unknown/);
  assert.doesNotMatch(record(summary,last),/old target/);
});

test("a hidden duplicate or an intervening branch summary invalidates the association",()=>{
  for (const gap of ["hidden","branch","custom"]) {
    const sm=SessionManager.inMemory();
    send(sm,call("x","refund R-42"));
    const hidden=gap==="hidden" ? result(sm,"x","DO-NOT-LEAK") : undefined;
    if (gap==="branch") sm.branchWithSummary(sm.getLeafId(),"new branch");
    if (gap==="custom") sm.appendCustomMessageEntry("changed","new scope",true);
    const id=result(sm,"x","OK");
    if (hidden) sm.appendContextEdit(hidden,null);
    const summary=render(sm);
    assert.match(record(summary,id),/action=unknown/);
    assert.doesNotMatch(summary,/DO-NOT-LEAK/);
  }
});

test("long commands keep their lookup ID, not executable fragments, including keyword focus",()=>{
  const sm=SessionManager.inMemory();
  const owner=send(sm,call("job","send --target old "+"x".repeat(1500)+" --dry-run"));
  const id=result(sm,"job","Recorded RC-834");
  for(const focus of ["","RC-834"]){
    const line=record(render(sm,focus),id);
    assert.ok(line.includes("action="+owner+" …") && line.includes("RC-834"),line);
    assert.doesNotMatch(line,/send --target/);
  }
  sm.appendContextEdit(id,{content:"updated RC-329"});
  const updated=record(render(sm,"RC-329"),id);
  assert.match(updated,/action=unknown/);
  assert.doesNotMatch(updated,/RC-834/);
});

test("instructions accompanied by an image retain its explicit pointer but not the bytes",()=>{
  const sm=SessionManager.inMemory();
  const id=sm.appendMessage({role:"user",content:[text("只删除图中标红资源。"),
    {type:"image",data:"NEVER-IN-SUMMARY",mimeType:"image/png"}]});
  const summary=render(sm);
  for(const token of [id,"[images: 1]","只删除图中标红资源。"]) assert.ok(summary.includes(token),token);
  assert.doesNotMatch(summary,/NEVER-IN-SUMMARY/);
  sm.appendContextEdit(id,{content:"text only"});
  assert.doesNotMatch(render(sm),/images:|标红/);
});
