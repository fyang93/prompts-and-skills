import assert from "node:assert/strict";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import compact from "../../../packages/pi-compact/extensions/index.ts";
import { checkpoint } from "../../../packages/pi-compact/extensions/checkpoint.ts";

const txt = text => ({type:"text",text});
const user = content => ({role:"user",content,timestamp:1});
function host(sm) {
  let recall, dispatch;
  compact({
    registerTool(tool){ recall=tool; },
    on(name,fn){ if (name==="context") dispatch=fn; }
  });
  const ctx = {sessionManager:sm};
  return {
    async read(args) {
      return (await recall.execute("test",args,undefined,undefined,ctx)).content;
    },
    send() {
      const messages = structuredClone(sm.buildSessionProjection().messages);
      const before = structuredClone(messages);
      const out = dispatch({messages},ctx)?.messages ?? messages;
      assert.deepEqual(messages,before);
      return out;
    }
  };
}

function append(sm,id,content,mode,timestamp=3){
  const toolName = mode==="direct" ? "session_recall" : "codemode";
  const calls = [{name:mode==="nested" ? "session_recall" : "read",id:id+"/1",status:"ok"}];
  const nestedCalls = mode==="direct" ? undefined : {complete:mode!=="incomplete",calls};
  sm.appendMessage({role:"assistant",stopReason:"toolUse",timestamp:2,content:[
    {type:"toolCall",name:toolName,id,arguments:{}}
  ]});
  sm.appendMessage({role:"toolResult",toolName,toolCallId:id,isError:false,
    timestamp,nestedCalls,content,details:{copy:content}});
}

for (const mode of ["direct","nested","incomplete"]) {
  test(mode+": a later edit invalidates live recall copies, not the call/result pairing",async()=>{
    for(const useCut of [false,true]) for(const replacement of [null,{content:"REVISED"}]){
      const sm=SessionManager.inMemory();
      const id=sm.appendMessage(user([txt("OLD-AUTH"),{type:"image",data:"PRIVATE-IMAGE",mimeType:"image/png"}]));
      if(useCut) {
        const keep=sm.appendMessage(user("next"));
        sm.appendCompaction(checkpoint(sm.getBranch(),1,11000),keep,30000,{piCompact:1,limit:11000},true);
      }
      const h=host(sm);
      append(sm,"one",await h.read({id}),mode);
      append(sm,"two",await h.read({id,image:1}),mode);
      append(sm,"plain",[txt("unrelated result")],"ordinary");
      const before=sm.getLeafId();
      assert.match(JSON.stringify(h.send()),/PRIVATE-IMAGE/);
      sm.appendContextEdit(id,replacement);
      const fresh=sm.appendMessage(user("LIVE-VALUE"));
      append(sm,"three",await h.read({id:fresh}),mode);
      const resumed=SessionManager.inMemory(undefined,undefined,structuredClone([sm.getHeader(),...sm.getEntries()]));
      for(const session of [sm,resumed]){
        const ctx=host(session);
        const sent=ctx.send();
        const results=sent.filter(m=>m.role==="toolResult");
        assert.deepEqual(results.map(m=>m.toolCallId),["one","two","plain","three"]);
        assert.doesNotMatch(JSON.stringify(sent),/OLD-AUTH|PRIVATE-IMAGE/);
        assert.match(JSON.stringify(results[2]),/unrelated result/);
        assert.match(JSON.stringify(results[3]),/LIVE-VALUE/);
        if(replacement) assert.match(JSON.stringify(sent),/REVISED/);
        const b=session.getBranch();
        assert.doesNotMatch(checkpoint(b,b.length,11000,"OLD-AUTH"),/OLD-AUTH|PRIVATE-IMAGE/);
        assert.doesNotMatch(JSON.stringify(await ctx.read({query:"OLD-AUTH"})),/OLD-AUTH/);
      }
      sm.branch(before);
      assert.match(JSON.stringify(h.send()),/PRIVATE-IMAGE/);
    }
  });
}

test("a later recall may reuse an earlier tool ID, but cannot revive the stale copy",async()=>{
  const sm=SessionManager.inMemory();
  const id=sm.appendMessage(user("original"));
  const h=host(sm);
  append(sm,"reused",await h.read({id}),"direct",3);
  sm.appendContextEdit(id,{content:"updated"});
  append(sm,"reused",await h.read({id}),"direct",4);
  const results=h.send().filter(m=>m.role==="toolResult");
  assert.doesNotMatch(JSON.stringify(results),/original/);
  assert.match(JSON.stringify(results[1]),/updated/);
  sm.getBranch=()=>{throw Error("unavailable")};
  const raw=sm.getEntries().filter(e=>e.type==="message").map(e=>e.message);
  let dispatch;
  compact({on(k,fn){if(k==="context")dispatch=fn;},registerTool(){}});
  const safe=dispatch({messages:raw.filter(m=>m.role==="toolResult")},{sessionManager:sm});
  assert.doesNotMatch(JSON.stringify(safe.messages),/original|updated/);
});

test("search marks truncated edges; later withdrawal changes a previously complete hit",async()=>{
  const sm=SessionManager.inMemory();
  const old="批准发布 R-42"+"x".repeat(100);
  const id=sm.appendMessage(user(old));
  const h=host(sm);
  const hit=async()=>(await h.read({query:"R-42"}))[0].text;
  const first=await hit();
  sm.appendContextEdit(id,{content:old+"撤回以上授权，禁止发布。"});
  const after=await hit();
  assert.notEqual(first,after);
  assert.ok(after.endsWith(" …")||after.includes("禁止发布"));
  sm.appendContextEdit(id,{content:"前".repeat(3000)+old+"后".repeat(3000)});
  assert.match(await hit(),/\n> … .*R-42.* …$/);
  assert.ok((await h.read({id}))[0].text.startsWith("["+id+" user] offset=0\n> 前"));
});
