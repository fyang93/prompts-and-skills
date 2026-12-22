import test from "node:test";
import assert from "node:assert/strict";
import { search } from "../../../../packages/pi-search/src/search.mjs";

const config = { search: ["keenable"], width: 1, maxChars: 4000 };
const row = (url, snippet) => ({ url, title: "Widget documentation", snippet });
const render = (query, ...rows) => search({ query }, config, null, undefined, async () => rows);

test("a matching API section excludes unrelated version history on either side", async () => {
  const text = await render(
    "widget.install version added",
    row(
      "https://example.org/api",
      [
        "History: version 2.0 added this method",
        "#### widget.install(options)",
        "| Version | Notes |",
        "|---|---|",
        "| 6.0 | Added force flag |",
        "Example code: " + "x".repeat(500),
        "| 4.2 | Added in version 4.2 |",
        "#### widget.remove()",
        "Added in version 7.0",
      ].join("\n"),
    ),
  );
  assert.match(text, /widget\.install\(options\).*6\.0.*….*4\.2/);
  assert.doesNotMatch(text, /2\.0|7\.0|---/);
});

test("qualified API signatures outrank a matching runtime heading and longer names", async () => {
  const snippet = [
    "# Engine.js release notes", "Version 1", "## lib.openAsync(file)", "Version 2",
    "## `lib.open(file)`", "Version 3", "## lib.close()", "Version 4",
  ].join("\n");
  const text = await render("engine.js lib.open version", row("https://example.org/api", snippet));
  assert.match(text, /lib\.open\(file\).*Version 3/);
  assert.doesNotMatch(text, /Version [124]/);
});

test("class headings in inline code outrank a runtime title without selecting a sibling", async () => {
  const snippet = "# Runtime.js docs\n...\n## Class: `Blob`\nVersion 1\n## Class: `Folder`\nVersion 2";
  const text = await render("Runtime.js Folder class version", row("https://example.org/classes", snippet));
  assert.match(text, /Folder.*Version 2/);
  assert.doesNotMatch(text, /Version 1/);
});

test("a query term near the end of a result is not lost to prefix truncation", async () => {
  const text = await render(
    "最小版本",
    row("https://example.org/zh", "一般说明".repeat(140) + "\n最小版本是 3.9。"),
  );
  assert.match(text, /最小版本是 3\.9/);
  assert.ok(text.length < 400);
});

test("identical excerpts collapse without hiding distinct source URLs", async () => {
  const text = await render(
    "release",
    row("https://a.example.org", "release notes"),
    row("https://b.example.org", "release notes"),
  );
  assert.equal(text.match(/release notes/g)?.length, 1);
  assert.ok(text.includes("https://a.example.org") && text.includes("https://b.example.org"));
});
