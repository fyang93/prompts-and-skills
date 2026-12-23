import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { uploadName } from "../../../../packages/pi-browse/native/paths.mjs";

const native = new URL("../../../../packages/pi-browse/native/",import.meta.url);

// Exercise the Windows branches in isolated processes. No real registry,
// desktop profile, Chrome, network connection or named pipe is needed.
function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(),"browse-"));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const local = join(home,"张 三 %test%!");
  const env = { HOME:home, LOCALAPPDATA:local, SystemRoot:home };
  function run(code, overrides={}) {
    const script = `
      import { syncBuiltinESMExports } from "node:module";
      import fs from "node:fs";
      import assert from "node:assert/strict";
      import { join } from "node:path";
      Object.defineProperty(process,"platform",{value:"win32"});
      const native = new URL(${JSON.stringify(native)});
      ${code}
    `;
    return spawnSync(process.execPath,["--input-type=module","-e",script],{
      env:{...env,...overrides}, encoding:"utf8", cwd:home, timeout:5000
    });
  }
  return {home,local,run};
}

test("Windows registration is Unicode-safe, user-wide, and never taken over by another installation",t=>{
  const {home,local,run}=sandbox(t);
  const registry=join(home,"registry");
  const dir=join(local,"pi-browse");
  const manifest=join(local,"Google/Chrome/User Data/NativeMessagingHosts/dev.pi_browse.json");
  const isolated={PI_BROWSE_DIR:join(home,"test"), PI_BROWSE_USER_DATA_DIR:join(home,"profile")};
  function install(mode,env) {
    return run(`
      import cp from "node:child_process";
      cp.execFileSync = (exe,args,{env}) => {
        assert.match(exe,/powershell.exe$/i);
        assert.ok(args.includes("-NoProfile") && !args.at(-1).includes(env.PI_REG_MANIFEST));
        const file=join(process.env.HOME,"registry");
        const current=fs.existsSync(file) && fs.readFileSync(file,"utf8");
        if (current && current.toLowerCase()!==env.PI_REG_MANIFEST.toLowerCase()) {
          assert.equal(env.PI_REG_ACTION,"query");
          return "conflict";
        }
        if (env.PI_REG_ACTION==="add") fs.writeFileSync(file,env.PI_REG_MANIFEST,{flag:"wx"});
        else if (!current) return "missing";
        if (env.PI_REG_ACTION==="remove") fs.unlinkSync(file);
        return "owned\\r\\n";
      };
      syncBuiltinESMExports();
      process.argv[2]=${JSON.stringify(mode)};
      Object.defineProperty(process,"execPath",{value:"C:\\\\节点 %dev%!\\\\node.exe"});
      await import(new URL("install.mjs",native));
    `,env);
  }
  assert.match(install("--prepare",isolated).stderr,/user-wide/);
  assert.ok(!existsSync(registry));
  const first=install("--install");
  assert.equal(first.status,0,first.stderr);
  assert.equal(readFileSync(registry,"utf8"),manifest);
  const launcher=readFileSync(join(dir,"host.cmd"),"utf8");
  assert.ok(launcher.includes("%~dp0native\\host.mjs") && !launcher.includes(local));
  assert.match(launcher,/DisableDelayedExpansion[\s\S]*chcp 65001[\s\S]*节点 %%dev%%!/);
  assert.equal(install("--prepare").status,0);
  for (const mode of ["--install","--prepare"]) {
    assert.match(install(mode,isolated).stderr,/different Pi Browse registration/);
    assert.match(install(mode,{LOCALAPPDATA:join(home,"other")}).stderr,/different Pi Browse registration/);
  }
  assert.notEqual(install("--uninstall",isolated).status,0);
  assert.equal(readFileSync(registry,"utf8"),manifest);
  assert.equal(install("--uninstall").status,0);
  assert.ok(!existsSync(registry));
  assert.equal(install("--install").status,0);
  writeFileSync(registry,"another host");
  assert.equal(install("--uninstall").status,0);
  assert.equal(readFileSync(registry,"utf8"),"another host");
});

test("Windows pipe discovery skips one disappearing marker, but rejects unsafe or ambiguous peers",t=>{
  const {home,run}=sandbox(t);
  const result=run(`
    import net from "node:net";
    import { Duplex } from "node:stream";
    const {pipeName}=await import(new URL("paths.mjs",native));
    const {frame}=await import(new URL("frames.mjs",native));
    const dir=process.env.HOME;
    const marker=id=>join(dir,id+".pipe");
    const [old,live,other]=["aaaaaaaaaaaa","bbbbbbbbbbbb","cccccccccccc"];
    for (const id of [old,live]) fs.writeFileSync(marker(id),pipeName(dir,id));
    const read=fs.readFileSync;
    fs.readFileSync=(file,...args)=>{
      if (file===marker(old)) fs.unlinkSync(file);
      return read(file,...args);
    };
    let sent=0;
    net.createConnection=({path})=>{
      const socket=new Duplex({read(){},write(data,enc,done){
        sent++;
        this.push(frame({value:path},1024));
        done();
      }});
      process.nextTick(()=>socket.emit("connect"));
      return socket;
    };
    syncBuiltinESMExports();
    const {request}=await import(new URL("client.mjs",native));
    const probe=()=>request("check",undefined,false);
    assert.equal(await probe(),pipeName(dir,live));
    fs.writeFileSync(marker(other),pipeName(dir,live));
    await assert.rejects(probe(),/Unsafe/);
    fs.writeFileSync(marker(other),pipeName(dir,other));
    await assert.rejects(probe(),/Multiple/);
    assert.equal(sent,1);
  `,{PI_BROWSE_DIR:home});
  assert.equal(result.status,0,result.stderr);
});

test("Windows upload names reject streams, device aliases and traversal",()=>{
  assert.ok(uploadName("报告 1.txt",true));
  for (const name of ["..\\file","..//file","C:relative","file:stream","file.","file ","NUL","con.txt","COM¹"])
    assert.equal(uploadName(name,true),false,name);
});
