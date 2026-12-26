import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, chmodSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { MissingReply, request } from "../../../../packages/pi-browse/native/client.mjs";
import { frame, frames, replyLimit, requestLimit } from "../../../../packages/pi-browse/native/frames.mjs";
import { defaultDir, pipeName, pipePattern } from "../../../../packages/pi-browse/native/paths.mjs";

const origin = "chrome-extension://aoebkilgolidopblipfbddagbhnbnjlc/";
const install = join(import.meta.dirname, "../../../../packages/pi-browse/native/install.mjs");

function setup(t) {
  const home = mkdtempSync("/tmp/pi-browse-");
  const dir = join(home, "user's data");
  const profile = join(home, "profile");
  const previous = process.env.PI_BROWSE_DIR;
  process.env.PI_BROWSE_DIR = dir;
  const children = [];
  t.after(async () => {
    if (previous == null) delete process.env.PI_BROWSE_DIR;
    else process.env.PI_BROWSE_DIR = previous;
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode) continue;
      child.kill();
      await once(child, "exit");
    }
    rmSync(home, { force: true, recursive: true });
  });
  const env = { HOME: home, PI_BROWSE_DIR: dir, PI_BROWSE_USER_DATA_DIR: profile };
  execFileSync(process.execPath, [install], { env });
  const manifest = join(profile, "NativeMessagingHosts", "dev.pi_browse.json");
  const config = JSON.parse(readFileSync(manifest, "utf8"));
  // Like GUI Chrome: no shell initialization, no Node on PATH, different cwd.
  const opts = { env: { HOME: home, PATH: "" }, cwd: home };
  async function start() {
    const child = spawn(config.path, [origin], opts);
    children.push(child);
    child.stderr.pipe(process.stderr);
    const input = frames(child.stdout, requestLimit);
    const next = async () => (await input.next()).value;
    assert.deepEqual(await next(), { ready: true });
    return { child, next, reply: data => child.stdin.write(frame(data, replyLimit)) };
  }
  const sockets = () => readdirSync(dir).filter(file => file.endsWith(".sock"));
  return { home, dir, manifest, config, opts, start, sockets };
}

test("HOME-only installation does not write into an inherited desktop config", t => {
  const home = mkdtempSync("/tmp/pi-home-");
  t.after(() => rmSync(home, { force: true, recursive: true }));
  const env = { HOME: home + "/home", XDG_CONFIG_HOME: home + "/other-user" };
  const chrome = process.platform === "darwin" ? "Library/Application Support/Google/Chrome" : ".config/google-chrome";
  execFileSync(process.execPath, [install], { env });
  const path = join(env.HOME, chrome, "NativeMessagingHosts/dev.pi_browse.json");
  assert.equal(JSON.parse(readFileSync(path)).path, join(env.HOME, ".local/share/pi-browse/host"));
  assert.deepEqual(readdirSync(home), ["home"]);
});

test("framing rejects truncated, oversized and non-UTF8 messages", async () => {
  const decode = bytes => frames(Readable.from([bytes]), 100).next();
  const packet = frame("x", 100);
  await assert.rejects(decode(packet.subarray(0, -1)), /Truncated/);
  await assert.rejects(decode(Buffer.alloc(4, 255)), /length/);
  packet[5] = 255;
  await assert.rejects(decode(packet), /encoding/);
});

test("private, origin-bound installation; reject unsafe directories and endpoints", async t => {
  const { home, dir, manifest, config, opts } = setup(t);
  assert.deepEqual(config.allowed_origins, [origin]);
  assert.equal(config.type, "stdio");
  assert.equal(lstatSync(dir).mode & 0o777, 0o700);
  assert.equal(lstatSync(config.path).mode & 0o777, 0o700);
  assert.equal(lstatSync(manifest).mode & 0o777, 0o600);
  assert.notEqual(spawnSync(config.path, ["chrome-extension://other/"], opts).status, 0);
  await assert.rejects(request(null), /not connected/);
  symlinkSync(home, join(dir, "012345abcdef.sock"));
  await assert.rejects(request(null), /Unsafe/);
  chmodSync(dir, 0o755);
  await assert.rejects(request(null), /private directory/);
  process.env.PI_BROWSE_DIR = join(home, "link");
  symlinkSync(dir, process.env.PI_BROWSE_DIR);
  chmodSync(dir, 0o700);
  await assert.rejects(request(null), /private directory/);
});

test("trusted uploads use private immutable copies, never a caller path",async t=>{
  const {dir,start}=setup(t);
  const {child,next,reply}=await start();
  const cmd={op:"upload",trusted:true,value:"report.txt",file:"YWJj"};
  const result=request(cmd);
  const {id,payload}=await next();
  const path=payload.file;
  assert.ok(path.startsWith(dir+"/.upload-") && path.endsWith("/report.txt"));
  assert.equal(readFileSync(path,"utf8"),"abc");
  assert.equal(lstatSync(path).mode & 0o777,0o600);
  reply({id,value:"ok"});
  assert.equal(await result,"ok");
  for (const patch of [{value:"../other"},{value:"/absolute"},{file:"/tmp/other.txt"}])
    await assert.rejects(request({...cmd,...patch}),/staged/);
  child.stdin.end();
  await once(child,"exit");
  assert.throws(()=>readFileSync(path),{code:"ENOENT"});
});

test("concurrent requests, out-of-order, split and coalesced replies", { timeout: 5000 }, async t => {
  const { start, dir, sockets } = setup(t);
  const { child, next } = await start();
  const socket = lstatSync(join(dir, sockets()[0]));
  assert.ok(socket.isSocket());
  assert.equal(socket.mode & 0o777, 0o600);
  const inputs = [null, false, 0, "", { id: 99, error: "payload" }, "汉😀".repeat(60000), "fail"];
  const results = Promise.allSettled(inputs.map(x => request(x)));
  const replies = [];
  for (let i = 0; i < inputs.length; i++) {
    const { id, payload } = await next();
    const result = payload === "fail" ? { error: "page closed" } : { value: payload };
    replies.unshift(frame({ id, ...result }, replyLimit));
  }
  const bytes = Buffer.concat(replies);
  child.stdin.write(bytes.subarray(0, 2));
  child.stdin.write(bytes.subarray(2, 9));
  child.stdin.write(bytes.subarray(9));
  const values = await results;
  assert.deepEqual(values.slice(0, -1).map(x => x.value), inputs.slice(0, -1));
  assert.equal(values.at(-1).reason.message, "page closed");
  assert.ok(!(values.at(-1).reason instanceof MissingReply));
});

test("abort and timeout discard late replies, without replaying the action", { timeout: 5000 }, async t => {
  const { start } = setup(t);
  const { next, reply } = await start();
  await assert.rejects(request("cancelled", AbortSignal.abort()), e=>e.name==="AbortError" && !(e instanceof MissingReply));
  await assert.rejects(request("x".repeat(requestLimit)), /exceeds/);
  const controller = new AbortController();
  const aborted = assert.rejects(request("click", controller.signal), e=>e.name==="AbortError" && e instanceof MissingReply);
  const click = await next();
  assert.equal(click.payload, "click");
  controller.abort();
  await aborted;
  const expired = assert.rejects(request("submit", AbortSignal.timeout(150)), e=>e.name==="TimeoutError" && e instanceof MissingReply);
  const submit = await next();
  assert.equal(submit.payload, "submit");
  await expired;
  const result = request("check");
  const check = await next();
  assert.equal(check.payload, "check");
  reply({ id: click.id, value: "late" });
  reply({ id: submit.id, value: "late" });
  reply({ id: check.id, value: "current" });
  assert.equal(await result, "current");
});

test("cannot choose between profiles; EOF, crash and replacement never replay", { timeout: 5000 }, async t => {
  const { start, sockets } = setup(t);
  const first = await start();
  const other = await start();
  await assert.rejects(request("ambiguous"), /Multiple/);
  other.child.stdin.end();
  await once(other.child, "exit");
  assert.equal(sockets().length, 1);
  const result = assert.rejects(request("send"), /disconnect|ECONNRESET/);
  assert.equal((await first.next()).payload, "send");
  first.child.kill("SIGKILL");
  await once(first.child, "exit");
  await result;
  const replacement = await start();
  const check = request("check");
  const message = await replacement.next();
  assert.equal(message.payload, "check");
  replacement.reply({ id: message.id, value: "ok" });
  assert.equal(await check, "ok");
  assert.equal(sockets().length, 1);
});

test("automatic setup is isolated, stable, idempotent and removable", async t => {
  const home = mkdtempSync("/tmp/pi-setup-");
  t.after(()=>rmSync(home,{force:true,recursive:true}));
  const opts = {env:{HOME:home},cwd:home,encoding:"utf8"};
  const probe = `import {request} from "${new URL("../../../../packages/pi-browse/native/client.mjs",import.meta.url)}";
    await request({op:"tabs",session:"a"}).catch(e=>console.log(e.message))`;
  const first = execFileSync(process.execPath,["--input-type=module","-e",probe],opts);
  const dir = join(home,".local/share/pi-browse");
  assert.ok(first.includes(join(dir,"chrome")) && first.includes("chrome://extensions"));
  const launcher = readFileSync(join(dir,"host"),"utf8");
  assert.ok(launcher.includes(join(dir,"native/host.mjs")));
  assert.ok(!launcher.includes(dirname(install)));
  const marker = join(dir,"installed.json");
  const {manifest} = JSON.parse(readFileSync(marker));
  const inode = lstatSync(marker).ino;
  execFileSync(process.execPath,[install,"--prepare"],opts);
  assert.equal(lstatSync(marker).ino,inode);
  execFileSync(process.execPath,[install,"--uninstall"],opts);
  for(const f of [marker,manifest,join(dir,"host"),join(dir,"chrome/manifest.json")])
    assert.equal(lstatSync(f,{throwIfNoEntry:false}),undefined);
  const unsafe = spawnSync(process.execPath,[install],{...opts,env:{HOME:home,PI_BROWSE_DIR:home+"/other"}});
  assert.notEqual(unsafe.status,0);
  assert.equal(lstatSync(manifest,{throwIfNoEntry:false}),undefined);
});

test("--sync upgrades once, waits when busy, and never downgrades", {timeout: 8000}, async t => {
  const {home,dir,start} = setup(t);
  const env = {HOME:home, PI_BROWSE_DIR:dir, PI_BROWSE_USER_DATA_DIR:join(home,"profile")};
  const port = await start();
  const marker = join(dir, "installed.json");
  const deployed = JSON.parse(readFileSync(marker));
  const old = "0.1.0-123456789abc";
  const newer = "0.10.0-0123456789ab";
  async function run(live, action) {
    const child = spawn(process.execPath,[install,"--sync"],{env});
    const closed = once(child,"close");
    async function status(version) {
      const cmd = await port.next();
      assert.equal(cmd.payload.op,"status");
      port.reply({id:cmd.id,value:version});
    }
    await status(live);
    if (action) {
      const cmd = await port.next();
      assert.deepEqual(cmd.payload,{op:"reload",session:"installer",from:live});
      if (action === "busy") port.reply({id:cmd.id,error:"Browser busy; reload refused."});
      else {
        port.reply({id:cmd.id,value:"Reload requested"});
        await status(deployed.version);
      }
    }
    assert.equal((await closed)[0], action === "busy" ? 75 : 0);
  }
  writeFileSync(marker,JSON.stringify({...deployed,version:old}));
  await run(old,"busy");
  assert.equal(JSON.parse(readFileSync(marker)).version,deployed.version);
  await run(old,"upgrade");
  await run(deployed.version);
  await run(newer);
  writeFileSync(marker,JSON.stringify({...deployed,version:newer}));
  await run(old);
  assert.equal(JSON.parse(readFileSync(marker)).version,newer);
});

test("--sync recovers an empty lock and a killed owner, never a live owner", {timeout:8000}, async t => {
  const {home,dir,start} = setup(t);
  const env = {HOME:home, PI_BROWSE_DIR:dir, PI_BROWSE_USER_DATA_DIR:join(home,"profile")};
  const port = await start();
  const lock = join(dir,"sync.lock");
  mkdirSync(lock);
  const busy = () => assert.equal(spawnSync(process.execPath,[install,"--sync"],{env}).status,75);
  const owner = spawn(process.execPath,[install,"--sync"],{env});
  const killed = once(owner,"close");
  assert.equal((await port.next()).payload.op,"status");
  utimesSync(lock, 1, 1);
  busy();
  owner.kill("SIGKILL");
  await killed;
  const next = spawn(process.execPath,[install,"--sync"],{env});
  const closed = once(next,"close");
  const status = await port.next();
  assert.equal(status.payload.op,"status");
  port.reply({id:status.id,value:JSON.parse(readFileSync(join(dir,"installed.json"))).version});
  assert.equal((await closed)[0],0);
  assert.equal(lstatSync(lock,{throwIfNoEntry:false}),undefined);
});

test("--sync exit tolerates a successor taking over the empty lock", {timeout:8000}, async t => {
  const {home,dir,start} = setup(t);
  const port = await start();
  const hook = join(home,"takeover.cjs"), lock = join(dir,"sync.lock");
  writeFileSync(hook, `
    const fs = require("node:fs"), remove = fs.rmdirSync;
    fs.rmdirSync = (path, ...args) => {
      if (path === process.env.LOCK) {
        remove(path);
        fs.mkdirSync(path);
        fs.writeFileSync(path + "/successor", "");
      }
      return remove(path, ...args);
    };
    require("node:module").syncBuiltinESMExports();
  `);
  const env = {HOME:home, PI_BROWSE_DIR:dir, PI_BROWSE_USER_DATA_DIR:join(home,"profile"), LOCK:lock};
  const owner = spawn(process.execPath,["--require",hook,install,"--sync"],{env});
  let stderr = "";
  owner.stderr.on("data", chunk => { stderr += chunk; });
  const closed = once(owner,"close");
  const status = await port.next();
  port.reply({id:status.id,value:JSON.parse(readFileSync(join(dir,"installed.json"))).version});
  const [code] = await closed;
  assert.deepEqual(readdirSync(lock),["successor"]);
  assert.equal(stderr,"");
  assert.equal(code,0);
});

test("an interrupted native deployment leaves the previous host runnable", async t => {
  const {home,dir,start} = setup(t);
  const env = {HOME:home, PI_BROWSE_DIR:dir, PI_BROWSE_USER_DATA_DIR:join(home,"profile")};
  const copy = join(home,"source");
  for (const part of ["chrome","native"]) cpSync(join(dirname(install),"..",part),join(copy,part),{recursive:true});
  appendFileSync(join(copy,"native/paths.mjs"),"\nexport const nextBuild = true;\n");
  appendFileSync(join(copy,"native/host.mjs"),'\nimport { nextBuild } from "./paths.mjs";\n');
  const stop = join(home,"interrupt.cjs");
  writeFileSync(stop, `
    const fs = require("node:fs"), rename = fs.renameSync;
    fs.renameSync = (src, dst) => {
      if (dst.endsWith("paths.mjs")) process.exit(71);
      rename(src, dst);
    };
    require("node:module").syncBuiltinESMExports();
  `);
  const interrupted = spawnSync(process.execPath,["--require", stop, join(copy,"native/install.mjs")],{env});
  assert.equal(interrupted.status,71);
  assert.equal(readFileSync(join(dir,"native/host.mjs"),"utf8").includes("nextBuild"),false);
  await start();
});

test("--sync redeploys and requests one reload on a native-only update", {timeout:8000}, async t => {
  const {home,dir,start} = setup(t);
  const env = {HOME:home, PI_BROWSE_DIR:dir, PI_BROWSE_USER_DATA_DIR:join(home,"profile")};
  const copy = join(home,"source");
  for (const part of ["chrome","native"]) cpSync(join(dirname(install),"..",part),join(copy,part),{recursive:true});
  const installer = join(copy,"native/install.mjs");
  execFileSync(process.execPath,[installer],{env});
  const version = () => JSON.parse(readFileSync(join(dir,"installed.json"))).version;
  const old = version();
  const port = await start();
  appendFileSync(join(copy,"native/host.mjs"),"\n// new native build\n");
  const child = spawn(process.execPath,[installer,"--sync"],{env});
  const closed = once(child,"close");
  const status = await port.next();
  port.reply({id:status.id,value:old});
  const reload = await port.next();
  assert.deepEqual(reload.payload,{op:"reload",session:"installer",from:old});
  assert.notEqual(version(),old);
  assert.deepEqual(readFileSync(join(dir,"native/host.mjs")),readFileSync(join(copy,"native/host.mjs")));
  port.reply({id:reload.id,value:"Reload requested"});
  const check = await port.next();
  assert.equal(check.payload.op,"status");
  port.reply({id:check.id,value:version()});
  assert.equal((await closed)[0],0);
});

test("--reload refuses mismatched files and never retries a rejected maintenance request", {timeout:8000}, async t => {
  const {home,dir,start} = setup(t);
  const env = { HOME:home, PI_BROWSE_DIR:dir, PI_BROWSE_USER_DATA_DIR:join(home,"profile") };
  const port = await start();
  async function attempt(reason, tamper = false) {
    const child = spawn(process.execPath,[install,"--reload"],{env});
    const closed = once(child,"close");
    let errors = "";
    child.stderr.on("data",chunk=>{errors+=chunk;});
    const status = await port.next();
    assert.equal(status.payload.op,"status");
    const live = "0.2.1-000000000000";
    port.reply({id:status.id,value:live});
    if (!tamper) {
      const cmd = await port.next();
      assert.deepEqual(cmd.payload,{op:"reload",session:"installer",from:live});
      port.reply({id:cmd.id,error:reason});
    }
    assert.equal((await closed)[0],1);
    return errors;
  }
  assert.match(await attempt("Unknown browse operation."),/Unknown browse operation\./);
  assert.match(await attempt("Browser busy; reload refused."),/Browser busy/);
  appendFileSync(join(dir,"chrome","worker.js"),"\n");
  assert.match(await attempt("",true),/Deployment missing or changed/);
});

test("Windows default paths and named pipe naming are deterministic and scoped", () => {
  assert.match(
    defaultDir("win32", { LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" }),
    /Users[\\/]alice[\\/]AppData[\\/]Local[\\/]pi-browse$/,
  );
  const pipeA = pipeName("C:\\Users\\alice\\AppData\\Local\\pi-browse", "012345abcdef");
  const pipeB = pipeName("c:\\users\\alice\\appdata\\local\\pi-browse", "012345abcdef");
  const pipeC = pipeName("C:\\Users\\bob\\AppData\\Local\\pi-browse", "012345abcdef");
  assert.equal(pipeA, pipeB);
  assert.notEqual(pipeA, pipeC);
  assert.match(pipeA, pipePattern);
});
