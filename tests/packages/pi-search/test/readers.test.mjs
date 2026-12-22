import test from "node:test";
import assert from "node:assert/strict";
import { readPage } from "../../../../packages/pi-search/src/page.mjs";

const url = "https://93.184.216.34/";
const config = { read: ["http", "jina", "keenable"], maxChars: 6000 };
const shell = async () => ({ html: '<html><body><a href="/">Title</a><script>render()</script></body></html>' });

test("an empty JS shell falls through in order; a short static page does not", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (endpoint) => {
    calls.push(endpoint);
    if (endpoint.startsWith("https://r.jina.ai/")) return new Response("", { status: 429 });
    return Response.json({ results: [{ content: "Rendered page" }] });
  });
  const direct = await readPage({ url }, config, null, async () => ({
    html: "<html><body><main>42</main></body></html>",
  }));
  assert.match(direct, /42/);
  assert.equal(calls.length, 0);
  assert.match(await readPage({ url }, config, null, shell), /Rendered page/);
  assert.deepEqual(calls, ["https://r.jina.ai/" + url, "https://api.keenable.ai/v1/fetch/public"]);
  assert.match(await readPage({ url }, { ...config, read: ["http"] }, null, shell), /Title/);
  assert.equal(calls.length, 2);
});

test("GitHub, query strings and disabled readers cannot reach hosted extractors", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw Error("unexpected");
  });
  for (const target of ["https://github.com/a/b", "https://raw.githubusercontent.com/a/b", url + "?token=x"]) {
    await assert.rejects(
      readPage({ url: target }, { ...config, read: ["exa-mcp", "keenable", "jina"] }),
      /No applicable/,
    );
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("Exa fetch uses anonymous MCP, not Exa API credentials", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ result: { content: [{ text: "Parsed body" }] } }),
  );
  const text = await readPage({ url }, { ...config, read: ["exa-mcp"], apiKeys: { exa: "SECRET" } });
  assert.match(text, /Parsed body/);
  const [endpoint, options] = fetch.mock.calls[0].arguments;
  assert.equal(endpoint, "https://mcp.exa.ai/mcp");
  assert.equal(JSON.parse(options.body).params.name, "web_fetch_exa");
  assert.doesNotMatch(JSON.stringify(options), /SECRET/);
});
