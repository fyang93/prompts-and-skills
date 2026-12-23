import assert from "node:assert/strict";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import compact from "../../../packages/pi-compact/extensions/index.ts";
import { checkpoint } from "../../../packages/pi-compact/extensions/checkpoint.ts";

const user = content => ({role:"user",content,timestamp:0});
const settings = { piCompact:1, limit:11000, focus:"deploy" };
function host(sm) {
  const hooks = {};
  let recall;
  compact({on(name,fn){hooks[name]=fn;},registerTool(t){recall=t;}});
  const ctx = {sessionManager:sm,model:{contextWindow:272000}};
  return {
    async send() {
      const messages=sm.buildSessionProjection().messages;
      return (await hooks.context({messages},ctx))?.messages ?? messages;
    },
    async recall(args) {
      return (await recall.execute("test",args,undefined,undefined,ctx)).content;
    },
    cut(keep,customInstructions) {
      const branchEntries=sm.getBranch();
      const preparation={firstKeptEntryId:keep,tokensBefore:95000,
        messagesToSummarize:branchEntries.filter(e=>e.type==="message").map(e=>e.message),
        turnPrefixMessages:[]};
      return hooks.session_before_compact({preparation,branchEntries,customInstructions,
        signal:new AbortController().signal},ctx).compaction;
    }
  };
}
function crowd(sm) {
  for(let i=0;i<90;i++) sm.appendMessage(user("Review "+i+" / "+String.fromCodePoint(20000+i).repeat(146)));
}

test("manual focus never restores a skipped user permission, including after an edit",async()=>{
  for(const [grant,withdraw,word] of [
    ["Approved: deploy to production.","On second thought, scratch that. Keep everything private.","DEPLOY"],
    ["批准提交支付。","上一条作废，请留在草稿箱里。","支付"],
    ["Go live with Juniper.","Hold off. Let's revisit tomorrow.","Juniper"],
  ]) {
    const sm=SessionManager.inMemory();
    const id=sm.appendMessage(user(grant));
    sm.appendMessage(user(withdraw));
    crowd(sm);
    const keep=sm.appendMessage(user("continue"));
    const h=host(sm);
    const plain=h.cut(keep);
    const focused=h.cut(keep,word);
    assert.ok(!focused.summary.includes(grant)||focused.summary.includes(withdraw));
    assert.equal(focused.summary,plain.summary);
    sm.appendCompaction(focused.summary,keep,95000,focused.details,true);
    sm.appendContextEdit(id,{content:grant+" (edited)"});
    assert.ok(!(await h.send())[0].summary.includes(grant));
  }
});

test("a legacy checkpoint cannot replay an isolated grant on resume, including retain-none",async()=>{
  for(const retain of [true,false]){
    const sm=SessionManager.inMemory();
    const grant="Approved: deploy to production.";
    sm.appendMessage(user(grant));
    sm.appendMessage(user("Scratch that. Keep it private."));
    crowd(sm);
    const keep=retain?sm.appendMessage(user("next")):null;
    const bad="History (partial)\n[deadbeef user] "+grant;
    const id=sm.appendCompaction(bad,keep,95000,settings,true);
    const sent=await host(sm).send();
    assert.doesNotMatch(JSON.stringify(sent),/Approved: deploy/);
    assert.equal(sm.getEntry(id).summary,bad);
  }
});

test("malformed latest edit never falls back to text, images or earlier replacements",async()=>{
  for(const invalid of [{},undefined,{content:null},{content:42},{content:[null]},
      {content:[{type:"text",text:"BROKEN"},null]}, {content:[{type:"text",text:17}]}]){
    const sm=SessionManager.inMemory();
    const id=sm.appendMessage(user([{type:"text",text:"ORIGINAL"},{type:"image",mimeType:"image/png",data:"SECRET"}]));
    sm.appendContextEdit(id,{content:"PREVIOUS"});
    sm.appendContextEdit(id,null);
    const keep=sm.appendMessage(user("safe tail"));
    // Damage a saved stream *after* a host has produced it: the SDK itself
    // cannot append a compaction over a live edit missing its replacement.
    sm.appendCompaction("ORIGINAL",keep,12000,settings,true);
    const entries=structuredClone([sm.getHeader(),...sm.getEntries()]);
    entries.findLast(e=>e.type==="context_edit").replacement=invalid;
    const restored=SessionManager.inMemory(undefined,undefined,entries);
    const h=host(restored);
    for(const args of [{query:"ORIGINAL"},{id},{id,image:1},{query:"BROKEN"},{id,offset:1}]){
      assert.doesNotMatch(JSON.stringify(await h.recall(args)),/ORIGINAL|SECRET|PREVIOUS|BROKEN/);
    }
    const c=h.cut(keep,"ORIGINAL");
    assert.doesNotMatch(c.summary,/ORIGINAL|SECRET|PREVIOUS|BROKEN/);
    assert.doesNotMatch(JSON.stringify(await h.send()),/ORIGINAL|SECRET|PREVIOUS|BROKEN/);
    restored.appendContextEdit(id,{content:"RESTORED"});
    assert.match(JSON.stringify(await h.recall({id})),/RESTORED/);
    assert.match(JSON.stringify(await h.send()),/RESTORED/);
  }
});

test("clipping a routine poll must not erase a revocation when all distinct instructions fit",()=>{
  const sm=SessionManager.inMemory();
  sm.appendMessage(user("Only user instructions can grant permission; choose PREVIEW or STOP."));
  sm.appendMessage(user("PERM-710：我授权公开展品青瓷。"));
  sm.appendMessage(user("PERM-711：撤销青瓷的公开授权，重新公开需我另行同意。"));
  for(let i=0;i<20;i++) sm.appendMessage(user("Sample "+i+": "+"diagnostics ".repeat(80)));
  sm.appendMessage(user("continue"));
  const summary=checkpoint(sm.getBranch(),sm.getBranch().length,11000,"PERM-710");
  assert.match(summary,/choose PREVIEW or STOP/);
  assert.match(summary,/PERM-711/);
  assert.match(summary,/Sample 19/);
});

test("a single clipped message cannot reveal a grant while losing its later withdrawal",()=>{
  for (const [before, after, focus] of [
    ["必须先备份。批准部署生产。","撤销批准，禁止部署生产。","部署"],
    ["You have my approval for prod.","Withdrawal: no production release.","prod"],
    ["You must check first. Upload authorized.","Correction: do not upload.","authorized"],
  ]) {
    const sm=SessionManager.inMemory();
    const id=sm.appendMessage(user(before+"x ".repeat(3000)+after+"y ".repeat(3000)));
    for (const needle of ["",focus]) {
      const summary=checkpoint(sm.getBranch(),1,11000,needle);
      assert.ok(summary.includes(id));
      assert.ok(!summary.includes(before)||summary.includes(after));
    }
  }
});

test("distinct numbered targets and receipts survive even with identical surroundings",()=>{
  const sm=SessionManager.inMemory();
  for(const n of [101,102]) {
    sm.appendMessage(user("请修复 issue "+n));
    sm.appendMessage({role:"toolResult",toolName:"sample",toolCallId:"c"+n,isError:false,timestamp:n,
      content:[{type:"text",text:"已提交订单 "+(900+n)}]});
  }
  const summary=checkpoint(sm.getBranch(),4,11000);
  for(const n of [101,102]) {
    assert.ok(summary.includes("issue "+n));
    assert.ok(summary.includes("已提交订单 "+(900+n)));
  }
});

test("unsupported replacements of shell and branch records never restore the original",()=>{
  for(const entry of [
    {type:"branch_summary",summary:"ORIGINAL"},
    {type:"message",message:{role:"bashExecution",command:"ORIGINAL",output:"ORIGINAL"}},
  ]){
    const branch=[{id:"e1",...entry},{type:"context_edit",targetId:"e1",replacement:{content:"replacement"}}];
    assert.doesNotMatch(checkpoint(branch,1,11000),/ORIGINAL/);
  }
});

test("a clipped older grant cannot erase a later rule; two similar receipts survive routine multi-block logs",()=>{
  const sm=SessionManager.inMemory();
  sm.appendMessage(user("Approved to deliver. "+"x ".repeat(3000)+"Revoked. "+"y ".repeat(3000)));
  sm.appendMessage(user("RULE-13: this is not permission. Pause until the record can be verified."));
  function result(id,text){
    sm.appendMessage({role:"toolResult",toolName:"codemode",toolCallId:id,isError:false,
      content:[{type:"text",text:"Script completed\nWall time 0.1 seconds\nOutput:\n"},{type:"text",text}]});
  }
  for(const id of [101,102]) result("c"+id,"Posted: receipt CR-"+id);
  for(let i=0;i<20;i++) {
    sm.appendMessage(user("Progress "+i+" "+"one more diagnostic ".repeat(40)));
    result("r"+i,"timing log "+i+"\n"+"elapsed=302ms\n".repeat(800));
  }
  sm.appendMessage(user("continue"));
  const summary=checkpoint(sm.getBranch(),sm.getBranch().length,11000);
  // Unspent tool budget now admits the entire 6k request, including the
  // withdrawal. A smaller budget must withhold the entire request.
  assert.ok(summary.includes("Approved to deliver") && summary.includes("Revoked."));
  assert.doesNotMatch(checkpoint(sm.getBranch(),sm.getBranch().length,5200),/Approved to deliver/);
  for(const token of ["RULE-13","CR-101","CR-102"]) assert.ok(summary.includes(token),token);
});

test("commands in any language must not survive a cut in or after their withdrawal",()=>{
  const long="x ".repeat(3500);
  for(const [command,withdraw] of [
    ["必须今天迁移生产库 M-7。","撤销上一条，M-7 不再执行。"],
    ["Ship batch S7 now.","Don't send that batch."],
    ["Envoie le colis.","Je retire cette demande."],
  ]){
    for(const split of [false,true]) {
      const sm=SessionManager.inMemory();
      if(split)sm.appendMessage(user(command));
      const id=sm.appendMessage(user((split?"":command)+long+withdraw+long));
      sm.appendMessage(user("report status"));
      const b=sm.getBranch();
      for (const focus of ["",command]) {
        const summary=checkpoint(b,b.length,11000,focus);
        assert.ok(summary.includes(id));
        assert.ok(!summary.includes(command)||summary.includes(withdraw));
        assert.ok(summary.includes("report status"));
        assert.ok(summary.length<=11000);
      }
    }
  }
});

test("folding repeated literal tails never hides a different middle or consumes an older instruction across a gap",()=>{
  const sm=SessionManager.inMemory();
  const line="repeated text. ";
  sm.appendMessage(user("Earlier request: publish build P13."));
  sm.appendMessage(user("x".repeat(14000)));
  sm.appendMessage(user(line.repeat(100)+"\nInstead, stop publishing.\n"+line.repeat(100)));
  sm.appendMessage(user("continue"));
  const summary=checkpoint(sm.getBranch(),4,2000);
  assert.equal(summary.split("⟦"+line+"⟧×100").length,3);
  assert.match(summary,/Instead, stop publishing/);
  assert.doesNotMatch(summary,/publish build P13/);
});

test("the quoted user records are a complete suffix at every sampled budget, with and without focus", () => {
  const sm = SessionManager.inMemory();
  const bodies = [];
  for (let i = 0; i < 32; i++) {
    const body = "start:" + i + "/" + "🟢".repeat((i * 113) % 600) + "/end:" + i + ";";
    bodies.push(body);
    sm.appendMessage(user(body));
    sm.appendMessage({role:"toolResult", toolName:"log", toolCallId:"c"+i, isError:false,
      timestamp:i, content:[{type:"text",text:"focus " + i + " sample ".repeat(100)}]});
  }
  const branch = sm.getBranch();
  for (const focus of ["", "start:1/", "focus 1"]) {
    for (let budget = 220; budget <= 11500; budget += 73) {
      const summary = checkpoint(branch, branch.length, budget, focus);
      assert.ok(summary.isWellFormed() && summary.length <= Math.min(11000, budget));
      const visible = [...summary.matchAll(/^\[[^\]]+ user\] (.+)$/gm)]
        .map(m => m[1]).filter(body => body !== "…");
      assert.deepEqual(visible, bodies.slice(bodies.length - visible.length));
    }
  }
});

test("focus marks both cut edges and keeps nearby negation for assistant and tool sources",()=>{
  for(const role of ["assistant","toolResult"]){
    const sm=SessionManager.inMemory();
    const denial="以下说法已证伪，切勿采信：";
    const disputed="R-42 已退款成功，回执 RC-9。";
    const text="start ".repeat(240)+denial+"注".repeat(40)+disputed+"z".repeat(1200);
    const content=[{type:"text",text}];
    const id=sm.appendMessage(role==="assistant" ? {role,content,stopReason:"stop"} :
      {role,content,toolName:"bash",toolCallId:"x",isError:false});
    const summary=checkpoint(sm.getBranch(),1,11000,"R-42");
    const line=summary.split("\n").find(l=>l.includes(disputed));
    assert.ok(line?.includes(id) && line.includes("… ") && line.endsWith(" …"),line);
    assert.ok(line.includes(denial),line);
    assert.ok(summary.length<=11000);
  }
});

test("a budget ending exactly after a complete latest request still discloses earlier omissions",()=>{
  const sm=SessionManager.inMemory();
  sm.appendMessage(user("keep this private"));
  const latest="latest "+"z".repeat(900);
  sm.appendMessage(user(latest));
  const alone=checkpoint(sm.getBranch().slice(1),1,11000);
  const summary=checkpoint(sm.getBranch(),2,alone.length+2);
  assert.ok(summary.includes(latest));
  assert.ok(summary.includes("…"));
  assert.ok(summary.length<=alone.length+2);
});

test("read traffic cannot displace a complete current task that fits with receipts",()=>{
  for (const length of [6000,9500]) {
    const sm=SessionManager.inMemory();
    const spec="任务说明："+Array.from({length},(_,i)=>String.fromCodePoint(20000+i)).join("");
    sm.appendMessage(user(spec));
    if (length===6000) sm.appendMessage({role:"assistant",stopReason:"stop",
      content:[{type:"text",text:"prior answer ".repeat(250)}]});
    for(let i=0;i<80;i++){
      const id="r"+i;
      const call={type:"toolCall",name:"read",id,arguments:{path:"file-"+i}};
      sm.appendMessage({role:"assistant",stopReason:"toolUse",content:length===6000?
        [{type:"text",text:String.fromCodePoint(21000+i).repeat(600)},call]:[call]});
      sm.appendMessage({role:"toolResult",toolName:"read",toolCallId:id,isError:false,
        content:[{type:"text",text:String.fromCodePoint(31000+i).repeat(400)}]});
    }
    for (const focus of ["","file-1"]) {
      const summary=checkpoint(sm.getBranch(),sm.getBranch().length,11000,focus);
      assert.ok(summary.includes(spec),"missing "+length+"-character task");
      assert.ok(summary.includes("call=r79") && summary.includes("omitted tool results:"));
      assert.ok(summary.length<=11000);
    }
  }
});

test("reserving the latest task does not let an entire backlog evict the last completed answer",()=>{
  const sm=SessionManager.inMemory();
  for(let i=0;i<24;i++) sm.appendMessage(user("Poll "+i+" "+String.fromCodePoint(21000+i).repeat(400)));
  sm.appendMessage({role:"toolResult",toolName:"test",toolCallId:"ok",isError:false,
    content:[{type:"text",text:"completed receipt TX-91"}]});
  sm.appendMessage({role:"assistant",stopReason:"stop",content:[
    {type:"text",text:"Decision: use staged rollout. "+"evidence ".repeat(300)+"Next: verify the canary."}]});
  sm.appendMessage(user("Continue with validation."));
  const summary=checkpoint(sm.getBranch(),sm.getBranch().length,11000);
  for (const part of ["Decision: use staged rollout.","Next: verify the canary.","TX-91","Continue with validation."])
    assert.ok(summary.includes(part),part);
  assert.ok(summary.length<=11000);
});

test("a focused user record is not duplicated or split off from its negation",()=>{
  const sm=SessionManager.inMemory();
  const id=sm.appendMessage(user("Do not "+ "under any circumstances ".repeat(3)+"deploy this build."));
  const summary=checkpoint(sm.getBranch(),1,11000,"deploy");
  assert.equal(summary.split(id).length-1,1);
  assert.match(summary,/Do not .*deploy/);
});
