import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = process.env.PI_COMPACT_TEST_CLI ?? fileURLToPath(new URL("./bundle/cli.js", import.meta.resolve("@earendil-works/pi-coding-agent")));
const extension = fileURLToPath(new URL("../../../packages/pi-compact/extensions/index.ts", import.meta.url));

test("Codemode-only requests expose recall to the model but not to script storage", t=>{
  const cwd=mkdtempSync(join(tmpdir(),"recall-only-"));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const provider=join(cwd,"offline.ts");
  const session=join(cwd,"session.jsonl");
  writeFileSync(join(cwd,"settings.json"),JSON.stringify({codemode:{mode:"only"},cacheWarming:"off"}));
  writeFileSync(provider,`
    import { appendFileSync } from "node:fs";
    import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
    export default function(pi) {
      const fake=createFauxCore({provider:"offline",models:[{id:"test",contextWindow:65536,maxTokens:1024}]});
      const call=(name,args,id)=>()=>fauxAssistantMessage([fauxToolCall(name,args,{id})],{stopReason:"toolUse"});
      fake.setResponses([
        call("codemode",{code:'store("control","STORAGE-OK"); try { const v=await tools.session_recall({query:"SAMPLE-KEY"}); store("old",v); return v } catch { return "unavailable" }'},"save"),
        call("codemode",{code:'return [load("control"),load("old")]'},"load"),
        call("session_recall",{query:"SAMPLE-KEY"},"query"),
        call("session_recall",{search:"sample frozen"},"keywords"),
        ()=>fauxAssistantMessage("Finished")
      ]);
      pi.registerProvider("offline",{
        api:fake.api,models:fake.models,apiKey:"dummy",baseUrl:"https://offline.invalid",
        streamSimple(model,context,options){
          appendFileSync("visible.jsonl",JSON.stringify(context.messages.flatMap(m=>(m.toolsAdded??[]).map(t=>t.name)))+"\\n");
          return fake.streamSimple(model,context,options);
        }
      });
    }
  `);
  const child=spawnSync(process.execPath,[cli,"-p","--session",session,
    "--no-skills","--no-context-files","--no-mcp","--tools","codemode,session_recall,read",
    "-e",provider,"-e",extension,"--model","offline/test","SAMPLE-KEY FROZEN-VALUE"],
    {cwd,encoding:"utf8",timeout:20000,env:{HOME:cwd,PI_CODING_AGENT_DIR:cwd,PI_OFFLINE:"1",PATH:process.env.PATH}});
  assert.ifError(child.error);
  assert.equal(child.status,0,child.stderr);
  const lines=path=>readFileSync(path,"utf8").trim().split("\n").map(JSON.parse);
  const requests=lines(join(cwd,"visible.jsonl"));
  const results=lines(session).map(e=>e.message).filter(m=>m?.role==="toolResult");
  assert.deepEqual(results.map(m=>m.toolCallId),["save","load","query","keywords"]);
  assert.match(JSON.stringify(results[1].content),/STORAGE-OK/);
  assert.match(JSON.stringify(results[2].content),/FROZEN-VALUE/);
  assert.doesNotMatch(JSON.stringify(results.slice(0,2)),/FROZEN-VALUE/);
  assert.match(JSON.stringify(results[3].content),/FROZEN-VALUE/);
  assert.equal(requests.length,5);
  for(const names of requests) {
    assert.ok(names.includes("session_recall")&&names.includes("codemode")&&!names.includes("read"),names);
  }
});
