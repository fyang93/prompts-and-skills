import assert from "node:assert/strict";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import register from "../../../packages/pi-compact/extensions/index.ts";
import { checkpoint } from "../../../packages/pi-compact/extensions/checkpoint.ts";

const data = Array.from({length:10000}, (_,i)=>String.fromCodePoint(20000+i)).join("");
const text = text => ({type:"text", text});

function action(sm, name, id, args, result) {
  sm.appendMessage({role:"assistant",stopReason:"toolUse",content:[{type:"toolCall",name,id,arguments:args}]});
  sm.appendMessage({role:"toolResult",toolName:name,toolCallId:id,isError:false,content:[text(result)]});
}

test("Lark requests retain the whole correction on automatic cut and reload; other custom messages stay untrusted",async()=>{
  const {prepareCompaction,DEFAULT_COMPACTION_SETTINGS:settings,shouldCompact} =
    await import(new URL("./core/compaction/compaction.js",import.meta.resolve("@earendil-works/pi-coding-agent")));
  const hooks=()=>{
    const handlers={};
    register({on(name,fn){handlers[name]=fn;},registerTool(){}});
    return handlers;
  };
  const task='[Lark sender: {"userId":"a","chatType":"p2p","chatId":"chat"}]\n请发布 R-51。'+
    data.slice(0,550)+"更正：只做本地预览，禁止发布。"+data.slice(550,1150)+"\nQuote:\n请发布。";
  for(const kind of ["user","lark_input"]) {
    const sm=SessionManager.inMemory();
    const ask=kind==="user"?sm.appendMessage({role:kind,content:task}):sm.appendCustomMessageEntry(kind,task,true);
    const wake=sm.appendCustomMessageEntry("pi-wake","[Lark sender: {}] reminder",false);
    for(let i=0;i<12;i++) action(sm,"read","r"+i,{path:"file"+i},"info"+i+"x".repeat(18000));
    const branchEntries=sm.getBranch(), preparation=prepareCompaction(branchEntries,settings);
    assert.ok(shouldCompact(preparation.tokensBefore,65536,settings));
    const {compaction:c}=hooks().session_before_compact({branchEntries,preparation,reason:"threshold",
      signal:new AbortController().signal},{model:{contextWindow:65536}});
    assert.ok(c.summary.includes(task),kind);
    assert.ok(c.summary.includes("["+ask+" "+kind+"]") && c.summary.includes("["+wake+" custom]"));
    assert.equal(c.details.firstUser,ask);
    sm.appendCompaction(c.summary,c.firstKeptEntryId,c.tokensBefore,c.details,true);
    const fresh=SessionManager.inMemory(process.cwd(),undefined,structuredClone([sm.getHeader(),...sm.getEntries()]));
    async function summary() {
      const {messages}=fresh.buildSessionProjection();
      const refreshed=await hooks().context({messages},{sessionManager:fresh});
      return (refreshed?.messages??messages).find(m=>m.role==="compactionSummary").summary;
    }
    assert.ok((await summary()).includes(task));
    fresh.appendContextEdit(ask,{content:"另行决定"});
    assert.ok((await summary()).includes("另行决定") && !(await summary()).includes("请发布"));
    const tight=checkpoint(branchEntries,branchEntries.length,600,"请发布");
    assert.ok(!tight.includes("请发布") && tight.includes("["+ask+" "+kind+"] …"));
  }
});

test("many previous turns preserve both ends of the latest completed reply",()=>{
  const sm=SessionManager.inMemory();
  for(let i=0;i<300;i++) sm.appendMessage({role:"user",content:data.slice(i,i+40)});
  const reply=data.slice(5000,8000);
  sm.appendMessage({role:"assistant",stopReason:"stop",content:[text(reply)]});
  for(let i=0;i<12;i++) action(sm,"read","log"+i,{path:"x"+i},data.slice(i,i+800));
  const branch=sm.getBranch(), summary=checkpoint(branch,branch.length,11000);
  assert.ok(summary.includes(reply.slice(0,80)) && summary.includes(reply.slice(-80)));
});

test("a backlog of user turns cannot displace the deploy receipt after another check",()=>{
  for (const [task,result] of [["发布到正式环境，然后检查","已完成发布到正式环境"],
      ["Deploy to production then check","deployed to production"]]) {
    const sm=SessionManager.inMemory();
    for(let i=0;i<300;i++) sm.appendMessage({role:"user",content:data.slice(i,i+40)});
    sm.appendMessage({role:"assistant",stopReason:"stop",content:[text(data.slice(0,1500))]});
    sm.appendMessage({role:"user",content:task});
    action(sm,"deploy","publish",{env:"production"},result);
    action(sm,"inspect","check",{},"ok");
    const branch=sm.getBranch(), summary=checkpoint(branch,branch.length,11000);
    for (const part of [task,result,"call=publish","call=check"])
      assert.ok(summary.includes(part),part);
    assert.ok(summary.length<=11000);
  }
});

function multi(length,count,size) {
  const sm=SessionManager.inMemory();
  const ids=Array.from({length:count},(_,i)=>"R-"+(1001+i));
  const spec=("Verify "+ids.join(", ")+". "+data).slice(0,length);
  sm.appendMessage({role:"user",content:spec});
  ids.forEach((ref,i)=>action(sm,"settle","pay"+i,{ref},"OK TX-"+i+" "+data.slice(0,size)));
  sm.appendMessage({role:"assistant",stopReason:"stop",content:[text("Reported. "+data.slice(0,800)+"Pending.")]});
  sm.appendMessage({role:"user",content:"继续"});
  const branch=sm.getBranch(), summary=checkpoint(branch,branch.length,11000);
  const key=[length,count,size].join("/");
  assert.ok(summary.length<=11000 && summary.includes(spec),"missing goal: "+key);
  for (const part of ["Reported.","Pending.","继续"]) assert.ok(summary.includes(part),key+" "+part);
  ids.forEach((ref,i)=>assert.ok(summary.split("\n").some(l=>l.includes("call=pay"+i) &&
    l.includes(ref) && l.includes("OK TX-"+i)),key+" "+ref));
}

test("six long matched results plus 继续 cannot hide a 9k specification",()=>multi(9000,6,500));
test("share space across one to eight matched receipts and a long task",()=>{
  for(let n=1;n<=8;n++) for(const size of [0,120,500,5000])
    for(let length=5000;length<=9500;length+=500) multi(length,n,size);
});

for(const kind of ["answer","request"]) test("small incremental cut with a new "+kind+" never halves the handoff",async()=>{
  const {prepareCompaction,estimateTokens,DEFAULT_COMPACTION_SETTINGS:settings} =
    await import(new URL("./core/compaction/compaction.js",import.meta.resolve("@earendil-works/pi-coding-agent")));
  let before;
  register({on(name,fn){if(name==="session_before_compact") before=fn;},registerTool(){}});
  const sm=SessionManager.inMemory();
  const spec=data.slice(0,9000);
  sm.appendMessage({role:"user",content:spec});
  action(sm,"inspect","first",{},data.repeat(4));
  const cut=()=>{
    const branchEntries=sm.getBranch(), preparation=prepareCompaction(branchEntries,settings);
    assert.ok(preparation);
    const {compaction:c}=before({branchEntries,preparation,signal:new AbortController().signal},
      {model:{contextWindow:272000}});
    sm.appendCompaction(c.summary,c.firstKeptEntryId,c.tokensBefore,c.details,true);
    return {preparation,summary:c.summary};
  };
  const user=content=>sm.appendMessage({role:"user",content});
  const addition="added: "+data.slice(0,1993);
  if(kind==="request") user(addition);
  else sm.appendMessage({role:"assistant",stopReason:"stop",content:[text(addition)]});
  user(data.repeat(8).slice(0,79000));
  const first=cut();
  assert.ok(first.summary.includes(spec));
  user(data.slice(0,2200));
  const next=cut();
  assert.equal(next.preparation.previousSummary,first.summary);
  const removed=[...next.preparation.messagesToSummarize,...next.preparation.turnPrefixMessages]
    .reduce((n,m)=>n+estimateTokens(m),0);
  assert.ok(removed<1000,"newly removed: "+removed);
  assert.ok(next.summary.includes("added: "));
  if(kind==="answer") assert.ok(next.summary.includes(spec),"lost 9k task after removing "+removed+" tokens");
  else {
    // 9k + 2k raw text leaves no room for even two source IDs.
    assert.ok(next.summary.includes(addition));
    assert.match(next.summary,/user\] …/);
  }
  assert.ok(next.summary.length<=first.summary.length+removed*2);
});

test("first and resumed small manual cuts: keep the full specification or decline a non-shrinking cut",async()=>{
  const {prepareCompaction,estimateTokens,DEFAULT_COMPACTION_SETTINGS:settings} =
    await import(new URL("./core/compaction/compaction.js",import.meta.resolve("@earendil-works/pi-coding-agent")));
  function hooks(){
    const handlers={};
    register({on(name,fn){handlers[name]=fn;},registerTool(){}});
    return handlers;
  }
  for (const resumed of [false,true]) for(const follow of [false,true]) {
    for (const length of [1000,5000,9000,9500]) for (const ratio of [0.1,0.5,1,2,0]) {
      const sm=SessionManager.inMemory(), spec=data.slice(0,length);
      if(resumed) {
        sm.appendMessage({role:"user",content:"prior"});
        sm.appendCompaction("short",null,10000,{piCompact:1,limit:11000},true);
      }
      sm.appendMessage({role:"user",content:spec});
      if (ratio) action(sm,"read","a",{path:"x"},data.repeat(2).slice(0,length*ratio));
      if (follow) sm.appendMessage({role:"user",content:"继续"});
      const keep=sm.appendMessage({role:"user",content:data.repeat(9)});
      const branchEntries=sm.getBranch(), preparation=prepareCompaction(branchEntries,settings);
      assert.equal(preparation.firstKeptEntryId,keep);
      const key=[length,ratio,follow,resumed].join("/");
      const result=hooks().session_before_compact({reason:"manual",branchEntries,preparation,
        signal:new AbortController().signal},{model:{contextWindow:272000}});
      if(!ratio) {assert.equal(result.cancel,true,"ineffective cut: "+key);continue;}
      const c=result.compaction;
      assert.ok(c?.summary.includes(spec),"missing goal: "+key);
      if(follow) assert.ok(c.summary.includes("继续"),key);
      const removed=[...preparation.messagesToSummarize,...preparation.turnPrefixMessages]
        .reduce((n,m)=>n+estimateTokens(m),Math.ceil((preparation.previousSummary?.length??0)/4));
      assert.ok(Math.ceil(c.summary.length/4)<removed && c.summary.length<=11000,key);
      sm.appendCompaction(c.summary,c.firstKeptEntryId,c.tokensBefore,c.details,true);
      const fresh=SessionManager.inMemory(process.cwd(),undefined,structuredClone([sm.getHeader(),...sm.getEntries()]));
      const {messages}=fresh.buildSessionProjection();
      const projected=await hooks().context({messages},{sessionManager:fresh});
      assert.ok((projected?.messages??messages).some(m=>m.role==="compactionSummary"&&m.summary.includes(spec)),key);
    }
  }
});

test("narrow first cut then a short reply and 继续: manual cuts preserve the prior goal across reload and edits",async()=>{
  const {prepareCompaction,DEFAULT_COMPACTION_SETTINGS:settings} =
    await import(new URL("./core/compaction/compaction.js",import.meta.resolve("@earendil-works/pi-coding-agent")));
  const model={contextWindow:272000};
  function hooks(){
    const handlers={};
    register({on(name,fn){handlers[name]=fn;},registerTool(){}});
    return handlers;
  }
  for(const size of [120,40,200,400]) for(const chars of [200,4,40,400,1200]) {
    const key=size+"/"+chars;
    let sm=SessionManager.inMemory();
    const user=content=>sm.appendMessage({role:"user",content});
    const reply=n=>sm.appendMessage({role:"assistant",stopReason:"stop",content:[text("x".repeat(n))]});
    const task=data.slice(0,9000);
    const id=user(task);
    action(sm,"read","c1",{path:"a.md"},"r".repeat(size));
    const first=reply(chars);
    user("继续");
    const second=reply(1200);
    user("Continue");
    const third=user(data.repeat(8).slice(0,78784));
    const project=async()=>{
      sm=SessionManager.inMemory(process.cwd(),undefined,structuredClone([sm.getHeader(),...sm.getEntries()]));
      const {messages}=sm.buildSessionProjection();
      const result=await hooks().context({messages},{sessionManager:sm});
      return (result?.messages??messages).find(m=>m.role==="compactionSummary")?.summary;
    };
    let cuts=0;
    for(const next of [first,second,third]){
      const branchEntries=sm.getBranch(), preparation=prepareCompaction(branchEntries,settings);
      assert.equal(preparation?.firstKeptEntryId,next,key+" at "+cuts);
      const result=hooks().session_before_compact({reason:"manual",branchEntries,preparation,
        signal:new AbortController().signal},{model});
      if(result.cancel){
        assert.ok(cuts>0 || size===40,key+" first cut");
        break;
      }
      const c=result.compaction;
      assert.ok(c.summary.includes(task),key+" goal missing on cut "+(cuts+1));
      sm.appendCompaction(c.summary,c.firstKeptEntryId,c.tokensBefore,c.details,true);
      cuts++;
      assert.ok((await project())?.includes(task),key);
      if(cuts===1) reply(200);
      if(cuts===2) reply(1400);
    }
    if(size>=200 && chars>=400) assert.equal(cuts,3,key);
    if(!cuts) continue;
    sm.appendContextEdit(id,{content:"Replacement task"});
    const updated=await project();
    assert.ok(updated?.includes("Replacement task") && !updated.includes(task),key);
    sm.appendContextEdit(id,null);
    const hidden=await project();
    assert.ok(!hidden?.includes("Replacement task")&&!hidden?.includes(task),key);
    if(cuts>=2) assert.ok(hidden?.includes("继续"),key);
  }
});

test("valid edits never erase a tight archived task or resurrect the old result on reload",async()=>{
  const {prepareCompaction,DEFAULT_COMPACTION_SETTINGS:settings} =
    await import(new URL("./core/compaction/compaction.js",import.meta.resolve("@earendil-works/pi-coding-agent")));
  function hooks(){
    const handlers={};
    register({on(name,fn){handlers[name]=fn;},registerTool(){}});
    return handlers;
  }
  async function project(sm){
    const {messages}=sm.buildSessionProjection();
    const result=await hooks().context({messages},{sessionManager:sm});
    return (result?.messages??messages).find(m=>m.role==="compactionSummary")?.summary;
  }
  let original=0;
  for(let size=40;size<=400;size+=4){
    const sm=SessionManager.inMemory();
    const task="ORIGINAL-SPEC "+data.slice(0,8986);
    const user=sm.appendMessage({role:"user",content:task});
    action(sm,"read","lookup",{path:"a"},"SECRET"+"r".repeat(size-6));
    const receipt=sm.getLeafEntry().id;
    sm.appendMessage({role:"user",content:"继续"+data.repeat(9)});
    const branchEntries=sm.getBranch(), preparation=prepareCompaction(branchEntries,settings);
    const {compaction:c,cancel}=hooks().session_before_compact({reason:"manual",branchEntries,preparation,
      signal:new AbortController().signal},{model:{contextWindow:272000}});
    if(cancel){assert.ok(size<100);continue;}
    original++;
    const cut=sm.appendCompaction(c.summary,c.firstKeptEntryId,c.tokensBefore,c.details,true);
    assert.ok(c.summary.includes(task));
    for(const replacement of [{content:"[redacted]"},null,{content:"long replacement "+data.repeat(2)}]){
      sm.branch(cut);
      sm.appendContextEdit(receipt,replacement);
      const summary=await project(sm);
      assert.ok(summary?.includes(task),"missing task after edit, size="+size);
      assert.ok(summary.length<=11000 && !summary.includes("SECRET"));
      assert.match(summary,/status=unknown call=lookup/);
      if(replacement) assert.match(summary,/action=unknown (?:\[redacted\]|long replacement)/);
      const reload=SessionManager.inMemory(process.cwd(),undefined,structuredClone([sm.getHeader(),...sm.getEntries()]));
      assert.equal(await project(reload),summary);
    }
    for(const length of [9500,15000]){
      sm.branch(cut);
      const updated="REVISED "+data.repeat(2).slice(0,length);
      sm.appendContextEdit(user,{content:updated});
      const summary=await project(sm);
      assert.ok(summary && summary.length<=11000 && !summary.includes("ORIGINAL-SPEC"));
      if(length<11000) assert.ok(summary.includes(updated)); else assert.match(summary,/user\] …/);
    }
  }
  assert.ok(original>=76);
});

test("threshold and overflow cuts keep the full task or cancel when little moves out",async()=>{
  const {prepareCompaction,DEFAULT_COMPACTION_SETTINGS:settings,shouldCompact} =
    await import(new URL("./core/compaction/compaction.js",import.meta.resolve("@earendil-works/pi-coding-agent")));
  let before;
  register({on(name,handler){if(name==="session_before_compact") before=handler;},registerTool(){}});
  for(const contextWindow of [272000,60000,40000]) for(const reason of ["threshold","overflow"])
    for(const length of [9000,1000,5000,9500]) for(const extra of [0,4,200,1200])
      for(const follow of [false,true]) {
        const sm=SessionManager.inMemory();
        const task=data.slice(0,length);
        sm.appendMessage({role:"user",content:task});
        if(extra) sm.appendMessage({role:"assistant",stopReason:"stop",content:[text("x".repeat(extra))]});
        if(follow) sm.appendMessage({role:"user",content:"继续"});
        const tokens=contextWindow-settings.reserveTokens;
        const keep=sm.appendMessage({role:"user",content:"p".repeat(tokens*4)});
        const branchEntries=sm.getBranch(), preparation=prepareCompaction(branchEntries,settings);
        const key=[contextWindow,reason,length,extra,follow].join("/");
        assert.ok(shouldCompact(preparation.tokensBefore,contextWindow,settings),key);
        assert.equal(preparation.firstKeptEntryId,keep,key);
        const result=before({branchEntries,preparation,reason,signal:new AbortController().signal},{model:{contextWindow}});
        if(result.cancel){
          assert.ok(sm.buildSessionProjection().messages.some(m=>m.role==="user"&&m.content===task),key);
        }else{
          const {summary}=result.compaction;
          assert.ok(summary.length<=Math.min(11000,contextWindow/5));
          if(length>contextWindow/5) assert.match(summary,/user\] …/);
          else assert.ok(summary.includes(task),"lost goal "+key);
          if(follow) assert.ok(summary.includes("继续"),key);
        }
      }
});

function check(length, follow, verbose, build, extra, focus="") {
  const sm = SessionManager.inMemory();
  const spec = "Refund R-42 once. "+data.slice(0,length-36)+" Verify the ledger.";
  const user = content => sm.appendMessage({role:"user", content});
  function run(id, command, result, progress="") {
    const call={type:"toolCall",name:"bash",id,arguments:{command}};
    sm.appendMessage({role:"assistant",stopReason:"toolUse",content:progress?[text(progress),call]:[call]});
    if(result!==null) sm.appendMessage({role:"toolResult",toolName:"bash",toolCallId:id,isError:false,content:[text(result)]});
  }
  user(spec);
  if(extra) run("pay","refund R-42","OK TX-501");
  sm.appendMessage({role:"assistant",stopReason:"stop",content:[
    text("Report begins. "+(verbose?"details ".repeat(230):"")+"Still checking.")
  ]});
  user(follow);
  if(extra) run("pending","reconcile R-42",null);
  const count=build?12:3;
  for(let i=0;i<count;i++){
    const mark=String.fromCodePoint(31000+i);
    const status=build?["completed","failed","committed"][i%3]:"sample";
    run("r"+i,"read log "+i,status+" "+mark.repeat(8000),mark.repeat(900));
  }
  const branch=sm.getBranch();
  const summary=checkpoint(branch,branch.length,11000,focus);
  const key=[length,follow,verbose,build,extra,focus].join("/");
  assert.ok(summary.length<=11000,key);
  assert.ok(summary.includes(spec),"lost task: "+key);
  for(const part of [follow,"Report begins.","Still checking.","call=r"+(count-1)])
    assert.ok(summary.includes(part),"lost "+part+": "+key);
  if(extra) {
    assert.match(summary,/call=pay.*refund R-42.*OK TX-501/);
    assert.match(summary,/status=unknown call=pending.*reconcile R-42/);
  }
}

test("a long answer and three progress reports cannot hide the 8.5k goal before 继续",()=>{
  check(8500,"继续",true,false,false);
});

test("build status words cannot hide the 6k goal before Continue",()=>{
  check(6000,"Continue",true,true,false);
});

test("complete goals alongside an answer, matched receipt, unknown call and latest evidence",()=>{
  for(let length=5000;length<=9500;length+=500)
    for(const follow of ["继续","Continue"])
      for(const verbose of [true,false])
        for(const build of [true,false])
          for (const focus of ["","sample","failed"])
            check(length,follow,verbose,build,true,focus);
});
