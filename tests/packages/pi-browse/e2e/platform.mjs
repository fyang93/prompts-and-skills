import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { isolated, launch, prepare, until } from "../bench/chrome.mjs";
import { request } from "../../../../packages/pi-browse/native/client.mjs";

test("Chrome reuses the hidden grants tab until the user visits it", async t => {
  const home = mkdtempSync("/tmp/browse-credits-");
  const env = isolated(home);
  process.env.PI_BROWSE_DIR = env.PI_BROWSE_DIR;
  let checks = 0, redirect = false;
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Content-Type","text/html");
    if (req.url === "/general") {
      if (redirect) return res.writeHead(302,{Location:"/login"}).end();
      checks++;
      return res.end('<input readonly value="org-demo">');
    }
    if (req.url === "/billing/credit-grants") {
      return res.end("<table><tr><th>Received<th>State<th>Balance<th>Expires<tr><td>reading-" + checks + "</table><input id=draft>");
    }
    res.end("<title>Working tab</title>");
  }).listen(0,"127.0.0.1");
  let chrome;
  t.after(async () => {
    await chrome?.close();
    server.close();
    rmSync(home, {recursive:true, force:true, maxRetries:4});
  });
  await once(server,"listening");
  const base = "http://127.0.0.1:" + server.address().port + "/";
  const {extension} = await prepare("browse",env);
  // Redirect only the disposable extension to the local fixture.
  const source = extension + "/platform.js";
  const original = readFileSync(source,"utf8");
  const local = original.replace("https://platform.openai.com/settings/organization/",base);
  assert.notEqual(local,original);
  writeFileSync(source,local.replace("Date.now() + 14000","Date.now() + 2500"));
  chrome = await launch(env,extension);
  const working = await chrome.open(base);
  await until(async () => !!await request({op:"status"},undefined,false).catch(() => false),"native connection");
  const check = async n => {
    const result = await request({session:"pi-codex-plan",op:"platformCredits",org:"org-demo"},undefined,false);
    assert.match(result,new RegExp("reading-" + n + "$"));
    assert.equal(await chrome.evaluate(working,"document.visibilityState"),"visible");
    return (await chrome.pages()).filter(t => t.url === base + "billing/credit-grants").map(t => t.targetId);
  };
  const first = await check(1);
  assert.equal(first.length,1);
  const url = base + "billing/credit-grants";
  const browse = (op,tab) => request({session:"another",op,tab},undefined,false);
  assert.doesNotMatch(await browse("tabs"),/credit-grants/);
  await assert.rejects(browse("see",url),/exactly one/);
  await chrome.evaluate(first[0],"history.replaceState({},'',location.href); true");
  assert.deepEqual(await check(2),first);
  await chrome.call("Target.activateTarget",{targetId:first[0]});
  await until(() => chrome.evaluate(first[0],"!document.hidden"),"first tab visible");
  await chrome.evaluate(first[0],"document.querySelector('#draft').value = 'unsaved'");
  await chrome.call("Target.activateTarget",{targetId:working});
  const next = await check(3);
  assert.equal(next.length,2);
  assert.ok(next.includes(first[0]));
  assert.match(await chrome.evaluate(first[0],"document.body.innerText"),/reading-2/);
  assert.match(await browse("see",url),/unsaved/);
  redirect = true;
  for (let n = 0; n < 2; n++) {
    await assert.rejects(check(4),/not ready/);
    assert.ok(!(await chrome.pages()).some(t => t.url === base + "login"));
  }
  redirect = false;
  assert.equal((await check(4)).length,2);
  const from = await request({op:"status"},undefined,false);
  await request({op:"reload",session:"installer",from},undefined,false).catch(() => {});
  await until(async () => (await chrome.pages()).filter(t => t.url === url).length === 1,"idle cleanup before reload");
  assert.equal(await chrome.evaluate(first[0],"document.querySelector('#draft').value"),"unsaved");
});
