import test from "node:test";
import assert from "node:assert/strict";
import { credential, lookup } from "../../../../packages/pi-search/src/search.mjs";

test.beforeEach((t) => {
  const env = process.env;
  process.env = { ...env, DEEPSEEK_API_KEY: "", OPENAI_API_KEY: "" };
  t.after(() => { process.env = env; });
});

test("local status follows credential precedence; anonymous routes ignore keys", () => {
  const env = { EXA_API_KEY: "env-secret", OPENAI_API_KEY: "api-secret" };
  const pi = () => ({ type: "api_key", key: "stored-secret" });
  const config = { apiKeys: { exa: "json-secret" } };
  assert.equal(credential("exa-lite", config, pi, env).key, "env-secret");
  assert.equal(credential("exa-lite", config, pi, {}).key, "json-secret");
  assert.equal(credential("openai", {}, pi, {}).key, "stored-secret");
  assert.equal(credential("openai", {}, () => ({ type: "oauth" }), {}).key, undefined);
  assert.equal(credential("codex", {}, pi, env).label, "Not signed in");
  assert.equal(credential("codex", {}, () => ({ type: "oauth" }), {}).label, "Signed in via Pi");
  assert.equal(credential("brave", {}, pi, {}).label, "Key missing");
  for (const id of ["keenable", "exa-mcp", "parallel-mcp"])
    assert.deepEqual(credential(id, config, pi, env), { label: "Key free" });
});

test("menu and request agree on env, then JSON, then Pi", async (t) => {
  const stored = () => ({ type: "api_key", key: "pi-key" });
  const request = t.mock.method(globalThis, "fetch", async () => Response.json({ results: [] }));
  const json = { apiKeys: { deepseek: "json-key" } };
  for (const [env, config, source, expected] of [
    [" env-key ", json, "env", "env-key"],
    [" ", json, "JSON", "json-key"],
    ["", {}, "Pi", "pi-key"],
  ]) {
    process.env.DEEPSEEK_API_KEY = env;
    assert.equal(credential("deepseek", config, stored).label, "Key set in " + source);
    await lookup("deepseek", "query", 1, config, { stored });
    assert.ok(request.mock.calls.at(-1).arguments[1].headers.authorization === "Bearer " + expected);
  }
});

test("DeepSeek defers dynamic keys to Pi only at request time", async (t) => {
  const get = t.mock.fn(async () => "resolved-key");
  const modelRegistry = { getApiKeyForProvider: get };
  const request = t.mock.method(globalThis, "fetch", async () => Response.json({ results: [] }));
  for (const stored of [() => undefined, () => ({ type: "api_key", key: "!command" })]) {
    const status = credential("deepseek", {}, stored);
    assert.match(status.label, /Pi/);
    assert.equal(status.key, undefined);
    await lookup("deepseek", "query", 1, {}, { stored, modelRegistry });
    assert.equal(request.mock.calls.at(-1).arguments[1].headers.authorization, "Bearer resolved-key");
  }
  await lookup("deepseek", "query", 1, { apiKeys: { deepseek: "direct" } }, { modelRegistry });
  assert.equal(request.mock.calls.at(-1).arguments[1].headers.authorization, "Bearer direct");
  assert.deepEqual(get.mock.calls.map((call) => call.arguments), [["deepseek"], ["deepseek"]]);
  await assert.rejects(lookup("deepseek", "query", 1, {}, {}), /Missing key/);
  assert.equal(request.mock.callCount(), 3);
});

test("Credits uses one official Responses request and never Codex auth", async (t) => {
  const url = "https://example.org/release";
  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      output: [
        { type: "web_search_call", status: "completed" },
        {
          type: "message",
          content: [{ text: "June release.", annotations: [{ type: "url_citation", url, start_index: 13 }] }],
        },
      ],
    }),
  );
  const hits = await lookup(
    "openai",
    "release",
    1,
    { openaiModel: "test-model", apiKeys: { openai: "test-key" } },
    {},
  );
  assert.equal(mock.mock.callCount(), 1);
  const [endpoint, opts] = mock.mock.calls[0].arguments;
  assert.equal(endpoint, "https://api.openai.com/v1/responses");
  assert.equal(opts.headers.authorization, "Bearer test-key");
  assert.equal(JSON.parse(opts.body).model, "test-model");
  assert.equal(JSON.parse(opts.body).max_tool_calls, 1);
  assert.equal(hits[0].url, url);
});
