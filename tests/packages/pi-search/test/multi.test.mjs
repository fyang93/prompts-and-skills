import assert from "node:assert/strict";
import test from "node:test";
import { pageCache, readPage } from "../../../../packages/pi-search/src/page.mjs";

const url = "https://docs.example.org/reference";
const config = { read: ["http"], maxChars: 500 };

function fixture(body) {
  let calls = 0;
  const cache = pageCache(async () => {
    assert.equal(++calls, 1);
    return body;
  });
  return (match, offset = 0, hash = "") => readPage({ url: url + hash, match, offset }, config, null, cache);
}

test("one literal preserves symbol selection; batches reuse the full HTML or explicit fragment", async () => {
  const read = fixture({
    html: '<main><dl><dt id="api.open">open(file)</dt><dd>first</dd></dl>' +
      '<dl><dt id="api.close">close(fd)</dt><dd>second</dd></dl></main>',
  });
  const one = await read("open()");
  assert.doesNotMatch(one, /second/);
  assert.equal(await read(["open()"]), one);
  const both = ["open()", "close()"];
  assert.match(await read(both), /first[^]*second/);
  const fragment = await read(both, 0, "#api.close");
  assert.match(fragment, /second/);
  assert.doesNotMatch(fragment, /first/);
  assert.equal(await read(["open()"]), one);
});

test("overlapping literal windows merge once; missing terms do not cause new reads", async () => {
  const read = fixture("aXb " + "z".repeat(600) + "A.B evidence [x] trailing");
  const result = await read(["[x]", " a.b ", "A.B", "absent"]);
  assert.match(result, /A\.B evidence \[x\] trailing$/);
  assert.equal(result.split("evidence").length, 2);
  assert.doesNotMatch(result, /aXb|…/);
  assert.match(await read(["missing", "unknown"]), /No match in extracted text/);
});

test("first hits share the budget before repeated windows, with a stable offset", async () => {
  const read = fixture(("common " + "x".repeat(800)).repeat(6) + "rare");
  const terms = ["common", "rare"];
  const first = await read(terms);
  assert.match(first, /common[^]*rare[^]*offset=500/);
  assert.equal(first.slice(first.indexOf("\n") + 1, first.lastIndexOf("\n")).length, 500);
  const next = await read(terms, 500);
  assert.match(next, /common[^]*offset=1000/);
  assert.doesNotMatch(next, /rare/);
});

test("PDF hits and continuations retain physical pages, including after blank pages", async () => {
  const read = fixture({ pdf: "alpha\f\f" + ("alpha " + "x".repeat(800)).repeat(3) + "\fbeta\f" });
  const terms = ["alpha", "beta"];
  assert.match(await read(terms), /p\. 1\]\nalpha[^]*p\. 4\]\nbeta[^]*p\. 3\]\nalpha[^]*offset=500/);
  assert.match(await read(terms, 500), /p\. 3\]/);
  assert.doesNotMatch(await read(terms, 0, "#page=4"), /alpha/);
});

test("overlapping repeated words cannot push a distant target off screen", async () => {
  const read = fixture("one two ".repeat(12000) + "last signal");
  const text = await read(["one", "two", "last"]);
  assert.match(text, /one two[^]*last signal[^]*offset=500/);
});

test("a numbered section gets context below its heading, not just its index entry", async () => {
  const body = "Contents\n7. Project scope .... 12\n8. Notes .... 13\n" + "x".repeat(3000) +
    "\n\n7. Project scope\n\n" + "body ".repeat(250) + "final datum\n\n8. Notes\n\nend";
  const result = await readPage({ url, match: ["7.", "8."] }, { ...config, maxChars: 6000 }, null, async () => body);
  assert.match(result, /final datum/);
  assert.ok(result.indexOf("final datum") < result.indexOf(".... 12"));
});

test("coincident headings share one allocation rather than displacing later evidence", async () => {
  const body = "Intro\n\nEfficiency report\n\n" + "a".repeat(2700) + "\n\nResult table\n\n" +
    "b".repeat(1600) + "Margin: 31%\n\n" + "x".repeat(2000);
  const result = await readPage({ url, match: ["Efficiency", "report", "Result", "table"] },
    { ...config, maxChars: 4200 }, null, async () => body);
  assert.match(result, /Margin: 31%/);
});

test("case folding keeps source offsets and long literals share the remaining context", async () => {
  const unicode = fixture("İ".repeat(200) + "Target");
  assert.match(await unicode(["target", "other"]), /Target/);
  const long = "a".repeat(450);
  const both = fixture(long + "-".repeat(900) + "rare");
  assert.match(await both([long, "rare"]), /a{450}[^]*rare/);
});

test("a continuation inside a PDF page label restores only the missing prefix", async () => {
  const read = fixture({ pdf: "first\fsecond" });
  const label = "[PDF p. 2]\n";
  const start = "[PDF p. 1]\nfirst\n".length;
  for (let i = 0; i <= label.length; i++)
    assert.ok((await read(["first", "second"], start + i)).endsWith(label + "second"));
});

test("match typographic spaces and soft line breaks without changing the quoted evidence", async () => {
  const read = fixture("Release\u00a021 finalized.\nUse new\nthreads with 12\u202f345 items.");
  const result = await read(["Release 21", "new threads", "12 345"]);
  assert.match(result, /Release\u00a021 finalized\.\nUse new\nthreads with 12\u202f345 items\./);
  assert.match(await read("Release 21"), /Release\u00a021/);
  assert.match(await read("new threads"), /new\nthreads/);
  assert.match(await read("12 345"), /12\u202f345/);
  assert.match(await read("Release21"), /No match/);
  assert.match(await fixture("Page end\fstart")("end start"), /No match/);
  const pdf = fixture({ pdf: "First\fShip\u00a0date\nJuly 14" });
  assert.match(await pdf("Ship date"), /PDF p\. 2/);
});

test("validate array bounds and literals before fetching", async () => {
  const read = fixture("six");
  for (const match of [[], Array(7).fill("x"), ["ok", " "], ["ok", 42]]) {
    await assert.rejects(read(match), /match/);
  }
  assert.match(await read(["one", "two", "three", "four", "five", "six"]), /six/);
});
