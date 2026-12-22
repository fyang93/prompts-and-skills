// Live regression: non-interactive gh issue view --comments can omit the question.
import { strict as assert } from "node:assert";
import { readPage } from "../../../../packages/pi-search/src/page.mjs";

const url = "https://github.com/mozilla/readability/issues/700";
const text = await readPage({ url }, { read: ["gh"], maxChars: 6000 });
assert.ok(text.startsWith("[gh] " + url));
assert.match(text, /Malformed images and paragraphs \(safari gets it right\)/i);
assert.match(text, /@vprelovac[\s\S]+@gijsk/);
console.log("Issue #700: title and original author precede replies.");
