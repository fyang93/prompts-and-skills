import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createPlatformCredits } from "../../../../packages/pi-browse/chrome/platform.js";

function fixture(t) {
  t.mock.timers.enable({apis:["setTimeout","Date"]});
  const channel = () => {
    const listeners = new Set();
    return {
      addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn),
      send: (...args) => listeners.forEach(fn => fn(...args)), count: () => listeners.size,
    };
  };
  const calls = [];
  const pages = new Map();
  let next = 7;
  const tabs = {
    onHighlighted:channel(), onReplaced:channel(),
    onActivated:channel(), onDetached:channel(), onUpdated:channel(), onRemoved:channel(), onMoved:channel(),
    async create(options) {
      assert.equal(options.active, false);
      assert.equal(options.windowId, 3);
      assert.equal(options.url,"about:blank");
      const id = next++;
      const tab = {id, windowId:3, status:"complete", active:false, url:options.url};
      pages.set(id,tab);
      calls.push("open " + id);
      return tab;
    },
    async get(id) {
      if (!pages.has(id)) throw Error("closed");
      return {...pages.get(id)};
    },
    async update(id, options) {
      assert.deepEqual(Object.keys(options),["url"]);
      calls.push(options.url.split("/").pop() + " " + id);
      pages.get(id).url = options.url;
      pages.get(id).documentId = "doc" + calls.length;
      tabs.onUpdated.send(id,{url:options.url, status:"loading"});
    },
    async remove(id) { calls.push("close " + id); pages.delete(id); tabs.onRemoved.send(id); },
  };
  let balance = 0;
  const api = {
    tabs, windows:{getLastFocused:async()=>({type:"normal",id:3})},
    webNavigation:{
      onCommitted:channel(),
      getFrame:async ({tabId}) => pages.get(tabId),
    },
    scripting:{executeScript:async opts=>{
      assert.equal(opts.world,"ISOLATED");
      const tab = pages.get(opts.target.tabId);
      assert.deepEqual(opts.args,[tab.url,"org-demo"]);
      return [{documentId:tab.documentId,result:tab.url.endsWith("/general")?"match":"table " + ++balance}];
    }},
  };
  const owner = createPlatformCredits(api);
  const credits = owner.check;
  const tick = async ms => { t.mock.timers.tick(ms); await setImmediate(); };
  async function run() {
    const result = credits("org-demo",Date.now()+3000);
    // Attach the rejection handler before advancing the two page reads.
    result.catch(() => {});
    await setImmediate();
    await tick(300);
    await tick(300);
    return result;
  }
  return {pages, calls, api, run, tick, credits, owner};
}

test("refreshes reuse one inactive tab, recheck the org and read fresh grants; idle cleanup resets", async t => {
  const {calls,run,api,tick} = fixture(t);
  assert.equal(await run(),"table 1");
  await tick(5 * 60_000);
  assert.equal(await run(),"table 2");
  await tick(5 * 60_000);
  assert.deepEqual(calls,["open 7","general 7","credit-grants 7","general 7","credit-grants 7"]);
  await tick(5 * 60_000);
  assert.equal(calls.at(-1),"close 7");
  assert.equal(api.tabs.onActivated.count(),0);
  assert.equal(api.tabs.onDetached.count(),0);
});

test("overlapping checks share work only within the same organization", async t => {
  const {calls,run,credits,api,tick} = fixture(t);
  const first = run();
  const second = credits("org-demo",Date.now()+3000);
  const other = credits("org-other",Date.now()+3000);
  other.catch(() => {});
  assert.deepEqual(await Promise.all([first,second]),["table 1","table 1"]);
  assert.deepEqual(calls,["open 7","general 7","credit-grants 7","general 7"]);
  api.scripting.executeScript = async opts => {
    assert.equal(opts.args[1],"org-other");
    return [{documentId:"other",result:"mismatch"}];
  };
  await tick(300);
  await assert.rejects(other,/mismatch/);
  assert.equal(calls.at(-1),"close 7");
});

test("activation permanently revokes ownership, even after switching away", async t => {
  const {calls,run,api} = fixture(t);
  api.scripting.executeScript = async () => {
    api.tabs.onActivated.send({tabId:7});
    api.tabs.onActivated.send({tabId:1});
    return [{documentId:"doc",result:"match"}];
  };
  await assert.rejects(run(), /changed/);
  assert.deepEqual(calls,["open 7","general 7"]);
});

for (const [name,take] of Object.entries({
  visit: tabs => { tabs.onActivated.send({tabId:7}); tabs.onActivated.send({tabId:1}); },
  move: tabs => tabs.onMoved.send(7),
  detach: tabs => tabs.onDetached.send(7),
  navigate: tabs => tabs.onUpdated.send(7,{url:"https://example.org/"}),
  multiselect: tabs => { tabs.onHighlighted.send({tabIds:[7,1]}); tabs.onHighlighted.send({tabIds:[1]}); },
  group: tabs => tabs.onUpdated.send(7,{groupId:2}),
  split: (tabs,pages) => { pages.get(7).splitViewId = 23; },
  replace: tabs => tabs.onReplaced.send(42,7),
  reload: (tabs,pages) => { pages.get(7).documentId = "user-reloaded"; },
  pin: tabs => tabs.onUpdated.send(7,{pinned:true}),
  close: (tabs,pages) => pages.delete(7),
  pending: (tabs,pages) => { pages.get(7).pendingUrl = "https://example.org/"; },
})) {
  test("never navigate or close the previous tab after idle " + name, async t => {
    const {calls,run,api,pages,tick} = fixture(t);
    await run();
    take(api.tabs,pages);
    await run();
    await tick(10 * 60_000);
    assert.deepEqual(calls,["open 7","general 7","credit-grants 7","open 8","general 8","credit-grants 8","close 8"]);
  });
}

test("idle cleanup rechecks the tab even if Chrome has not sent a navigation event", async t => {
  const {calls,run,pages,tick} = fixture(t);
  await run();
  pages.get(7).pendingUrl = "https://example.org/";
  await tick(10 * 60_000);
  assert.deepEqual(calls,["open 7","general 7","credit-grants 7"]);
});

test("wrong organization on reuse never reaches billing; unrelated tabs are left untouched", async t => {
  const {calls,run,api} = fixture(t);
  await run();
  api.scripting.executeScript = async () => {
    api.tabs.onActivated.send({tabId:1});
    return [{documentId:"doc",result:"mismatch"}];
  };
  await assert.rejects(run(), /mismatch/);
  assert.deepEqual(calls,["open 7","general 7","credit-grants 7","general 7","close 7"]);
});

test("no normal window means no background task", async t => {
  const {calls,run,api} = fixture(t);
  api.windows.getLastFocused = async () => ({type:"normal",incognito:true,id:1});
  await assert.rejects(run(),/No regular/);
  assert.deepEqual(calls,[]);
});

test("same-document loading is not takeover; even same-URL document replacement is", {timeout:3000}, async t => {
  const {run,api,owner,pages,calls,tick,credits} = fixture(t);
  await run();
  const page = pages.get(7);
  page.status = "loading";
  api.tabs.onUpdated.send(7,{url:page.url, status:"loading"});
  api.webNavigation.onCommitted.send({tabId:7,frameId:1,documentId:"child"});
  assert.ok(owner.owns(7));
  const refresh = credits("org-demo",Date.now()+3000);
  await setImmediate();
  assert.equal(calls.at(-1),"general 7");
  page.status = "complete";
  await tick(300);
  await tick(300);
  assert.equal(await refresh,"table 2");
  api.webNavigation.onCommitted.send({tabId:7,frameId:0,documentId:"replacement"});
  assert.ok(!owner.owns(7));
  await owner.closeIdle();
  assert.equal(calls.at(-1),"credit-grants 7");
});

test("takeover before create resolves prevents even the first navigation", async t => {
  const {run,api,calls} = fixture(t);
  const create = api.tabs.create;
  api.tabs.create = async options => {
    const tab = await create(options);
    api.tabs.onActivated.send({tabId:tab.id});
    return tab;
  };
  await assert.rejects(run(),/no longer owned/);
  assert.deepEqual(calls,["open 7"]);
});

for (const [url,close] of [
  ["https://platform.openai.com/login?return=1",true],
  ["https://auth.openai.com/log-in",true],
  ["https://platform.openai.com.example.org/login",false],
  ["https://example.org/",false],
]) {
  test("failed navigation cleanup checks the exact origin: "+url, async t => {
    const {api,credits,tick,pages,calls} = fixture(t);
    const update = api.tabs.update;
    api.tabs.update = async (id,options) => {
      await update(id,options);
      pages.get(id).url = url;
    };
    const failure = assert.rejects(credits("org-demo",Date.now()+300),/not ready|sign-in/);
    await setImmediate();
    await tick(300);
    await failure;
    assert.equal(calls.includes("close 7"),close);
  });
}

test("a stalled first navigation with no committed URL only closes for an expected destination", async t => {
  const {api,credits,tick,pages,calls} = fixture(t);
  for (const id of [7,8]) {
    api.tabs.update = async (tabId,{url}) => {
      Object.assign(pages.get(tabId),{url:"",pendingUrl:id === 7 ? url : "https://example.org/"});
    };
    const failure = assert.rejects(credits("org-demo",Date.now()+300),/not ready/);
    await setImmediate();
    await tick(300);
    await failure;
  }
  assert.deepEqual(calls,["open 7","close 7","open 8"]);
});

test("stale cleanup cannot close a tab after a refresh reclaimed it", async t => {
  const {run,api,tick,calls,owner} = fixture(t);
  await run();
  const get = api.tabs.get;
  const hold = Promise.withResolvers();
  api.tabs.get = id => { api.tabs.get = get; return hold.promise; };
  await tick(10 * 60_000);
  await run();
  hold.resolve(await get(7));
  await setImmediate();
  assert.ok(owner.owns(7));
  assert.ok(!calls.includes("close 7"));
  await owner.closeIdle();
  assert.equal(calls.at(-1),"close 7");
});
