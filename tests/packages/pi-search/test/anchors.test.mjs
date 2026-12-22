import test from "node:test";
import assert from "node:assert/strict";
import { extract } from "../../../../packages/pi-search/src/page.mjs";

test("heading permalink keeps its subheadings, not its neighbors or comments", async () => {
  const html =
    '<main><article>intro<h2>first</h2><h2>Call<a id="t">#</a></h2>' +
    "<p>Available <code>v2.3</code></p><!--internal--><h3>Errors</h3>TypeError" +
    "<h2>Other</h2>v1.0</article></main>";
  const body = await extract(html, "#t");
  assert.match(body, /Call#\s+Available v2\.3\s+Errors\s+TypeError/);
  assert.doesNotMatch(body, /first|intro|Other|v1\.0|internal/);
});

test("named anchors do not need CSS escaping and stop at a higher heading", async () => {
  const html = '<main>intro<a name="a:b"></a>\n<h4>Overview</h4><p>chosen</p><h2>Next</h2><p>after</p></main>';
  const body = await extract(html, "#a%3Ab");
  assert.match(body, /Overview\s+chosen/);
  assert.doesNotMatch(body, /intro|after/);
  assert.match(await extract(html, "#unknown"), /intro/);
  assert.match(await extract(html, "#%FF"), /intro/);
});

test("the body following a disclosure summary belongs to its API signature", async () => {
  const html =
    '<main><details><summary><section id="op">open()</section></summary>' +
    "<p>Returns a file</p></details><details><summary>close()</summary>Other</details></main>";
  const result = await extract(html, "#op");
  assert.match(result, /open\(\)[\s\S]*Returns a file/);
  assert.doesNotMatch(result, /close|Other/);
});

test("a heading inside a header wrapper falls back to the enclosing section", async () => {
  const html = '<main>intro<section><header><h2 id="t">Usage</h2></header><p>body</p></section>after</main>';
  assert.match(await extract(html, "#t"), /Usage\s+body/);
});
