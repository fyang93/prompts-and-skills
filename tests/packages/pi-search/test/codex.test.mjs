import test from "node:test";
import assert from "node:assert/strict";
import { search } from "../../../../packages/pi-search/src/search.mjs";

const config = { search: ["codex"], width: 1, maxChars: 1000 };
const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } };
const token = "test." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".test";
const ctx = { modelRegistry: { getApiKeyForProvider: async () => token } };
const url = "https://example.org/news";
const message = {
  type: "message",
  content: [{ text: "Published in March.", annotations: [{ type: "url_citation", url, start_index: 19 }] }],
};
const done = { type: "response.output_item.done", item: message };
const complete = (output) => ({ type: "response.completed", response: { output } });

for (const [name, events] of [
  ["streamed items only", [done, complete([])]],
  ["final output only", [complete([message])]],
  ["both formats", [done, complete([message])]],
  ["incomplete stream", [done]],
]) {
  test("Codex subscription: " + name, async (t) => {
    const mock = t.mock.method(globalThis, "fetch", async () =>
      new Response(events.map((event) => "data: " + JSON.stringify(event) + "\n\n").join("")),
    );
    const text = await search({ query: "release" }, config, ctx);
    assert.equal(mock.mock.calls.length, 1);
    assert.equal(mock.mock.calls[0].arguments[0], "https://chatgpt.com/backend-api/codex/responses");
    if (name === "incomplete stream") return assert.ok(!text.includes(url));
    assert.equal(text.split(url).length, 2);
    assert.match(text, /Published in March/);
  });
}

test("missing subscription never falls back to an API endpoint", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async () => { throw Error(); });
  const text = await search({ query: "release" }, config, { modelRegistry: { getApiKeyForProvider: async () => undefined } });
  assert.match(text, /Missing subscription/);
  assert.equal(mock.mock.callCount(), 0);
});
