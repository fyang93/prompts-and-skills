import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import https from "node:https";
import { extractionFiles } from "../../../../packages/pi-search/src/extractions.mjs";
import { pageCache, readPage } from "../../../../packages/pi-search/src/page.mjs";

const url = "https://93.184.216.34/report";
const config = { read: ["http", "exa-mcp", "jina"], maxChars: 500 };
const fileOf = (result) => result.match(/\nExtracted (?:text|section): (.+)$/)?.[1];
function session(t) {
  const files = extractionFiles();
  t.after(() => files.close());
  return files;
}

test("a filtered view keeps the entire extraction locally, with table spacing, and makes no extra requests", async (t) => {
  const files = session(t);
  const body = "Unit   Q1   Q2\n" + "ordinary row\n".repeat(200) + "Last value   20   30";
  let calls = 0;
  const cache = pageCache(async () => {
    calls++;
    return body;
  });
  const read = (params = {}) => readPage({ url, ...params }, config, null, cache, files);
  const first = await read();
  assert.match(first, /offset=500/);
  assert.doesNotMatch(first, /Last value/);
  const path = fileOf(first);
  assert.equal(readFileSync(path, "utf8"), body);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);
  const end = await read({ match: "last value" });
  assert.match(end, /Last value 20 30/);
  assert.equal(fileOf(end), path);
  const miss = await read({ match: "absent" });
  assert.match(miss, /No match in extracted text.*\nExtraction may be incomplete/);
  assert.equal(fileOf(miss), path);
  assert.equal(calls, 1);
  await files.close();
  assert.ok(!existsSync(path));
  assert.equal(await files.save(body), undefined);
});

test("no automatic hosted retry on a miss; the agent can select another enabled reader", async (t) => {
  const files = session(t);
  const request = t.mock.method(globalThis, "fetch", async (endpoint) =>
    endpoint.startsWith("https://mcp.exa.ai")
      ? Response.json({ result: { content: [{ text: "first part only" }] } })
      : new Response("last part " + "x".repeat(800) + " detail 42"),
  );
  const cache = async () => {
    throw Error("unsupported");
  };
  const read = (reader, target = url) =>
    readPage({ url: target, match: "detail", reader }, config, null, cache, files);
  const miss = await read();
  assert.match(miss, /No match in extracted text.*\nExtraction may be incomplete. Other readers: jina/);
  assert.equal(request.mock.callCount(), 1);
  const hit = await read("jina");
  assert.match(hit, /detail 42/);
  assert.match(readFileSync(fileOf(hit), "utf8"), /^last part/);
  await assert.rejects(read("keenable"), /not enabled/);
  await assert.rejects(read("jina", url + "?private"), /No applicable/);
  await assert.rejects(read("jina", "https://github.com/private/repo"), /No applicable/);
  assert.equal(request.mock.callCount(), 2);
});

test("direct access denial still stops an explicit remote reader", async (t) => {
  t.mock.method(https, "get", (_url, _options, callback) => {
    callback({ statusCode: 403, headers: {}, destroy() {} });
    return new EventEmitter();
  });
  const remote = t.mock.method(globalThis, "fetch", async () => new Response("unexpected"));
  await assert.rejects(readPage({ url, reader: "jina" }, config, null, pageCache(), session(t)), /Access denied/);
  assert.equal(remote.mock.callCount(), 0);
});

test("sensitive, opted-out and non-storable reads produce no file", async (t) => {
  const body = "secret ".repeat(200);
  const files = { save: t.mock.fn() };
  const direct = async () => body;
  for (const target of [url + "?token=secret", "https://raw.githubusercontent.com/owner/repo/main/file"])
    await readPage({ url: target }, config, null, direct, files);
  await readPage({ url }, { ...config, spillToFile: false }, null, direct, files);
  const cache = pageCache(async (_, signal, depth, policy) => {
    policy.ttl = 0;
    return body;
  });
  await readPage({ url }, config, null, cache, files);
  t.mock.method(globalThis, "fetch", async () => new Response(body, { headers: { "cache-control": "no-store" } }));
  await readPage({ url }, { ...config, read: ["jina"] }, null, null, files);
  assert.equal(files.save.mock.callCount(), 0);
});

test("an uncachable binary response cannot become a saved remote copy", async (t) => {
  t.mock.method(https, "get", (_url, _options, callback) => {
    callback({
      statusCode: 200,
      headers: { "content-type": "application/pdf", "cache-control": "private" },
      destroy() {},
    });
    return new EventEmitter();
  });
  t.mock.method(globalThis, "fetch", async () => new Response("visible ".repeat(200)));
  const view = await readPage({ url }, { ...config, read: ["http", "jina"] }, null, pageCache(), session(t));
  assert.match(view, /visible/);
  assert.equal(fileOf(view), undefined);
});

test("file failure does not lose evidence or trigger a different reader", async (t) => {
  const files = session(t);
  const original = process.env.TMPDIR;
  t.after(() => {
    if (original === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = original;
  });
  process.env.TMPDIR = import.meta.filename;
  const view = await readPage({ url }, config, null, async () => "success ".repeat(100), files);
  assert.match(view, /success/);
  assert.equal(fileOf(view), undefined);
});

test("a repeated session start discards files and cached pages even without shutdown", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "pi-search-test-"));
  const env = process.env;
  process.env = { ...env, HOME: home, PI_CODING_AGENT_DIR: home, TMPDIR: home };
  t.after(() => {
    process.env = env;
    rmSync(home, { recursive: true, force: true });
  });
  const { default: register } = await import("../../../../packages/pi-search/index.ts");
  const events = {}, tools = {};
  register({
    on(name, fn) { events[name] = fn; },
    registerTool(tool) { tools[tool.name] = tool; },
    registerCommand() {},
  });
  const get = t.mock.method(https, "get", (_, options, respond) => {
    const response = Readable.from([Buffer.from("body text")]);
    response.statusCode = 200;
    response.headers = { "content-type": "text/plain" };
    respond(response);
    return response;
  });
  const spill = async () => fileOf((await tools.read_page.execute("", { url, limit: 4 })).content[0].text);
  await events.session_start();
  const first = await spill();
  assert.ok(existsSync(first));
  await events.session_start();
  assert.ok(!existsSync(dirname(first)));
  const next = await spill();
  assert.notEqual(dirname(next), dirname(first));
  assert.ok(existsSync(next));
  assert.equal(get.mock.callCount(), 2);
  await events.session_shutdown();
  assert.ok(!existsSync(dirname(next)));
});

test("concurrent files stay bounded and isolated, and closing one session leaves others intact", async (t) => {
  const a = session(t),
    b = session(t);
  const paths = await Promise.all(Array.from({ length: 10 }, (_, i) => a.save(String(i))));
  const other = await b.save("9");
  assert.notEqual(other, paths[9]);
  assert.equal(paths.filter((p) => existsSync(p)).length, 8);
  assert.ok(!existsSync(paths[0]));
  await a.close();
  assert.ok(existsSync(other));
});

test("short reads stay inline, and a section file is not presented as a full document", async (t) => {
  const files = session(t);
  const html = '<main><section id="part">Title ' + "x".repeat(900) + "</section><p>Outside</p></main>";
  const cache = pageCache(async () => ({ html }));
  const a = await readPage({ url: url + "#part" }, config, null, cache, files);
  assert.match(a, /Extracted section:/);
  assert.doesNotMatch(readFileSync(fileOf(a), "utf8"), /Outside/);
  const b = await readPage({ url }, config, null, async () => "short", files);
  assert.equal(b, "[http] " + url + "\nshort");
});
