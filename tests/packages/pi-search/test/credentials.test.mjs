import test from "node:test";
import assert from "node:assert/strict";
import { credential, lookup } from "../../../../packages/pi-search/src/search.mjs";

test("local status follows credential precedence; anonymous routes ignore keys", () => {
  const env = { EXA_API_KEY: "env-secret", OPENAI_API_KEY: "api-secret" };
  const pi = () => ({ type: "api_key", key: "stored-secret" });
  const config = { apiKeys: { exa: "json-secret" } };
  assert.equal(credential("exa-lite", config, pi, env).key, "json-secret");
  assert.equal(credential("exa-lite", {}, pi, env).key, "env-secret");
  assert.equal(credential("openai", {}, pi, {}).key, "stored-secret");
  assert.equal(credential("openai", {}, () => ({ type: "oauth" }), {}).key, undefined);
  assert.equal(credential("codex", {}, pi, env).label, "Not signed in");
  assert.equal(credential("codex", {}, () => ({ type: "oauth" }), {}).label, "Signed in via Pi");
  assert.equal(credential("brave", {}, pi, {}).label, "Key missing");
  for (const id of ["keenable", "exa-mcp", "parallel-mcp"])
    assert.deepEqual(credential(id, config, pi, env), { label: "Key free" });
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
