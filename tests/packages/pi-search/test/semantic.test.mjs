import test from "node:test";
import assert from "node:assert/strict";
import { extract, pageCache, readPage } from "../../../../packages/pi-search/src/page.mjs";

test("non-visible targets, siblings and hidden headings cannot change the selected range", async () => {
  const html =
    '<main><template><h2 id="x">secret</h2></template><nav><a id="x">nav</a></nav>' +
    '<h2 id="x">Start</h2><h2 hidden>decoy</h2><script>fake</script><p>Keep <code>foo</code>.bar</p>' +
    "<div hidden>private</div><h2>Stop</h2></main>";
  assert.equal((await extract(html, "#x")).replace(/\s+/g, " ").trim(), "Start Keep foo.bar");
});

test("entity-encoded id works even without a main container", async () => {
  const text = await extract(
    '<article>other<h3 id="a&#46;b">Name</h3><p>result &amp; details</p><h3>next</h3></article>',
    "#a.b",
  );
  assert.equal(text.trim(), "Name\nresult & details");
});

test("a cached selection is independent of page budget and offset; TTL expires its text", async () => {
  let n = 0,
    clock = 0;
  const get = pageCache(
    async () => ({
      html: '<main><section id="a">A' + ++n + '0123456789</section><section id="b">other</section></main>',
    }),
    () => clock,
  );
  const read = async (hash, offset, maxChars) =>
    (
      await readPage({ url: "https://example.org/" + hash, offset }, { read: ["http"], maxChars }, null, get)
    ).split("\n")[1];
  assert.equal(await read("#a", 0, 4), "A101");
  assert.equal(await read("#a", 4, 5), "23456");
  assert.equal(await read("#b", 0, 5), "other");
  assert.equal(await read("#a", 0, 3), "A10");
  clock = 60001;
  assert.equal(await read("#a", 0, 3), "A20");
});

test("a reported shell still falls through even on repeated reads", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("Remote body"));
  const get = pageCache(async () => ({
    html: '<html><body><main><a>Home</a></main><script src="app.js"></script></body></html>',
  }));
  for (let i = 0; i < 2; i++) {
    const result = await readPage(
      { url: "https://93.184.216.34/" },
      { read: ["http", "jina"], maxChars: 6000 },
      null,
      get,
    );
    assert.match(result, /Remote body/);
  }
});
