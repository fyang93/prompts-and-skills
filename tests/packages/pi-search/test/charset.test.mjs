import assert from "node:assert/strict";
import https from "node:https";
import { Readable } from "node:stream";
import test from "node:test";
import { pageCache, readPage } from "../../../../packages/pi-search/src/page.mjs";

const url = "https://93.184.216.34/article";
const direct = { read: ["http"] };
const gbk = Buffer.from("d6d0cec4b2e2cad4", "hex"); // 中文测试
const sjis = Buffer.from("93fa967b8cea", "hex"); // 日本語

function serve(t, type, ...chunks) {
  return t.mock.method(https, "get", (_, options, respond) => {
    const response = Readable.from(chunks);
    response.statusCode = 200;
    response.headers = { "content-type": type };
    respond(response);
    return response;
  });
}

for (const [type, head, bytes, expected] of [
  ['Text/HTML; Charset="Shift_JIS"', '<meta charset="utf-8">', sjis, "日本語"],
  ["text/html", "<!-- <meta charset=utf-8> --><META CHARSET='gbk'>", gbk, "中文测试"],
  ["text/html", '<meta content="text/html; charset=Shift_JIS" http-equiv="Content-Type">', sjis, "日本語"],
]) {
  test("direct HTML decodes body and cached literal matches: " + head, async (t) => {
    const intro = "preface " + "x".repeat(200);
    const get = serve(t, type, Buffer.from(head + "<main>" + intro), bytes, Buffer.from("</main>"));
    const cache = pageCache();
    const read = (match) => readPage({ url, match }, direct, null, cache);
    assert.equal(await read(), "[http] " + url + "\n" + intro + expected);
    const hit = await read(expected);
    assert.ok(hit.endsWith(expected));
    assert.doesNotMatch(hit, /preface/);
    assert.equal(get.mock.callCount(), 1);
  });
}

test("plain text honors the HTTP charset, not tags in the body; a BOM overrides it", async (t) => {
  const tag = '<meta charset="utf-8">';
  const get = serve(t, "text/plain; charset=gbk", Buffer.from(tag), gbk);
  assert.ok((await readPage({ url }, direct)).endsWith(tag + "中文测试"));
  get.mock.restore();
  serve(t, "text/plain; charset=gbk", Buffer.from("\ufeff日本語", "utf16le"));
  assert.equal(await readPage({ url }, direct), "[http] " + url + "\n日本語");
});

for (const [type, bytes] of [
  ["text/plain; charset=unsupported", Buffer.from("not trustworthy")],
  ["text/html", Buffer.from("<meta charset=unknown><main>not trustworthy</main>")],
  ["text/plain; charset=utf-8", gbk],
]) {
  test("decode failure retries only permitted readers and is not cached: " + type, async (t) => {
    const get = serve(t, type, bytes);
    const remote = t.mock.method(globalThis, "fetch", async () => new Response("中文测试"));
    const cache = pageCache();
    const config = { read: ["http", "jina"] };
    await assert.rejects(readPage({ url }, direct, null, cache), /Read failed: http/);
    await assert.rejects(readPage({ url: url + "?private" }, config, null, cache), /Read failed: http/);
    assert.equal(remote.mock.callCount(), 0);
    assert.match(await readPage({ url, match: "中文" }, config, null, cache), /^\[jina\][^]*中文测试/);
    assert.equal(remote.mock.callCount(), 1);
    assert.equal(get.mock.callCount(), 3);
  });
}
