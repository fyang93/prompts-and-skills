import test from "node:test";
import assert from "node:assert/strict";
import { readPage } from "../../../../packages/pi-search/src/page.mjs";

const url = "https://example.org/records";
const read = (script, body = '<a href="/">Home</a>') =>
  readPage({ url }, { read: ["http"], maxChars: 1000 }, null, async () => ({
    html: "<html><head>" + script + "</head><body><main>" + body + "</main></body></html>",
  }));

test("published article metadata on a shell is labelled, visible prose wins", async () => {
  const data = JSON.stringify({
    "@graph": [
      { "@type": "WebSite" },
      {
        "@type": "Article",
        headline: "Important news",
        author: { name: "Mia" },
        articleBody: "An archived story.",
        internal: "SECRET",
      },
    ],
  });
  const script = '<script type="application/ld+json">' + data + "</script>";
  const text = await read(script, "Loading...");
  assert.match(text, /embedded data/);
  assert.match(text, /Important news\nMia\nAn archived story/);
  assert.doesNotMatch(text, /SECRET/);
  assert.doesNotMatch(await read("<template>" + script + "</template>"), /archived|embedded data/);
  assert.doesNotMatch(await read(script.replace("<script ", "<script hidden ")), /archived|embedded data/);
  assert.doesNotMatch(await read(script, "Current story"), /archived|embedded data/);
});

test("attributed posts are kept in order without serializing unrelated state or executing code", async () => {
  const data = JSON.stringify([
    { text: "One", author: { name: "Mia", private: "SECRET" } },
    { articleBody: "Two", author: "Sam" },
  ]);
  for (const script of [
    '<script type="application/json">' + data + "</script>",
    "<script>const posts = " + data + "; globalThis.__testExecuted = true;</script>",
  ]) {
    const text = await read(script);
    assert.match(text, /One — Mia\nTwo — Sam/);
    assert.doesNotMatch(text, /SECRET|globalThis/);
    assert.equal(globalThis.__testExecuted, undefined);
  }
});

test("mixed or executable state is not page content", async () => {
  for (const state of [
    '[{text:"SECRET",author:run()}]',
    '[{"text":"SECRET","author":"Mia"},{"token":"SECRET"}]',
    '[{"text":"SECRET","author":"Sam"}]',
  ]) {
    const result = await read("<script>let state = " + state + ";</script>");
    assert.doesNotMatch(result, /SECRET|embedded data/);
  }
});
