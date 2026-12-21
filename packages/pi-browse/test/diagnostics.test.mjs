import test from "node:test";
import assert from "node:assert/strict";
import {diagnostics} from "../chrome/diagnostics.js";

test("trace isolates tabs, ignores old events and exposes only one requested field",async()=>{
  let emit;
  const domains=[];
  const log=diagnostics({onEvent:{addListener(fn){emit=fn}},sendCommand:async (_,name)=>domains.push(name)});
  await assert.rejects(log.start(1,"https://site.test","token"));
  await log.start(1,"https://site.test");
  assert.deepEqual(domains,["Runtime.enable"]);
  await log.start(2,"https://site.test","quantity");
  const request = {url:"https://site.test/order?cookie=private",postData:'{"quantity":3,"secret":"hidden"}'};
  for (const tabId of [1,2]) emit({tabId},"Network.requestWillBeSent",{type:"Fetch",wallTime:Date.now()/1000,request});
  emit({tabId:2},"Runtime.consoleAPICalled",{timestamp:0,type:"error"});
  emit({tabId:2},"Network.requestWillBeSent",{type:"Fetch",wallTime:Date.now()/1000,
    request:{url:"https://unrelated.test?quantity=456"}});
  assert.equal(log.read(1),"");
  assert.equal(log.read(2),"request site.test quantity=3");
  for(let n=0;n<85;n++) emit({tabId:2},"Runtime.consoleAPICalled",{timestamp:Date.now(),type:"warning",args:["secret"]});
  assert.deepEqual(log.read(2).split("\n"),Array(80).fill("console warning"));
  log.stop(2);
  assert.equal(log.read(2),"");
});

test("a hung screenshot is bounded and detached; a late result cannot replace the next capture",async()=>{
  const {debugging} = await import("../chrome/debug.js");
  const first=Promise.withResolvers();
  let shots=0, detached=0;
  const event={addListener(){}};
  const debug=debugging({
    onDetach:event,onEvent:event,attach:async()=>{},detach:async()=>{detached++},
    sendCommand:async()=>++shots===1?first.promise:{data:"next"}
  },30);
  const shot=()=>debug.run(1,"owner","https://example.org",{op:"shot"},async()=>{},async()=>{throw Error()});
  await assert.rejects(shot(),/Screenshot timed out/);
  assert.equal(debug.owner(1),undefined);
  assert.equal(detached,1);
  first.resolve({data:"late"});
  assert.equal(await shot(),"next");
  assert.equal(detached,2);
});

test("late debugger attachment is quarantined until cleanup",async()=>{
  const {debugging} = await import("../chrome/debug.js");
  const pending=Promise.withResolvers();
  let detached=0;
  const event={addListener(){}};
  const debug=debugging({
    onDetach:event,onEvent:event,attach:()=>pending.promise,detach:async()=>{detached++},
    sendCommand:async()=>({data:"shot"})
  },30);
  const shot=()=>debug.run(2,"owner","https://example.org",{op:"shot"},async()=>{},async()=>{throw Error()});
  await assert.rejects(shot(),/attach timed out/);
  assert.throws(debug.assertReloadable,/Debugger busy/);
  await assert.rejects(shot(),/unresolved/);
  pending.resolve();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(detached,1);
  assert.equal(await shot(),"shot");
  debug.assertReloadable();
});

test("hidden trusted click: never replay; failed focus cleanup stops trace and quarantines writes until detached",async()=>{
  const {debugging}=await import("../chrome/debug.js");
  for (const fault of ["enable","restore","detach","none"]) {
    const calls=[];
    const detached=Promise.withResolvers();
    const debug=debugging({
      onEvent:{addListener(){}}, onDetach:{addListener(){}},
      attach:async()=>{},detach:async()=>{calls.push("detach");if(fault==="detach") await detached.promise;},
      async sendCommand(_,method,args) {
        if(method==="Emulation.setFocusEmulationEnabled") {
          const stage=args.enabled?"enable":"restore";
          calls.push(stage);
          if(stage===fault) return new Promise(()=>{});
        } else calls.push(args?.type||method);
      }
    },20);
    let n=0;
    const run=op=>debug.run(1,"a","https://example.org",{op,trusted:op==="click"},async()=>{},
      async phase=>phase==="confirm"?"effect unknown":JSON.stringify({x:2,y:2,hidden:!n++}));
    if(fault==="restore") await run("trace");
    if(fault==="none") assert.match(await run("click"),/unknown/);
    else await assert.rejects(run("click"),/timed out|restore failed|cleanup unresolved/);
    assert.deepEqual(calls.filter(s=>s!=="Runtime.enable"),[
      "enable",...(fault==="enable"?[]:["mouseMoved","mousePressed","mouseReleased"]),"restore","detach"
    ]);
    assert.equal(debug.owner(1),undefined);
    if(fault==="detach") {
      assert.throws(()=>debug.assertReady(1),/writes paused/);
      await assert.rejects(run("click"),/cleanup unresolved/);
      detached.resolve();
      await new Promise(resolve=>setImmediate(resolve));
    }
    debug.assertReady(1);
  }
});
