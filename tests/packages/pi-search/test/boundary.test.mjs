import test from "node:test";
import assert from "node:assert/strict";
import { readPage } from "../../../../packages/pi-search/src/page.mjs";
import { clip, search } from "../../../../packages/pi-search/src/search.mjs";

const page = (body, params, maxChars = 6000) =>
  readPage({ url: "https://example.org/rates", ...params }, { read: ["http"], maxChars }, null, async () => body);

test("a match cannot silently turn a 25 basis point cut into 5", async () => {
  const body = "Decision: 25 basis points." + " ".padEnd(160 - "5 basis points.".length, "x") + "rates";
  assert.match(await page(body, { match: "rates" }), /25 basis points/);
});

test("keep signed grouped decimals and dates whole around literal and PDF windows", async () => {
  for (const amount of ["−12,345.67%", "(23,004)", "2027-06-01", "+3.5%", "1.5万元"]) {
    const body = "x".repeat(300) + amount + "y".repeat(158) + "tag" + "z".repeat(398) + amount + " test";
    for (const raw of [body, { pdf: body }]) {
      const text = await page(raw, { match: "tag" });
      assert.equal(text.split(amount).length, 3, amount);
    }
  }
});

test("following the suggested offset reconstructs values across every interior cut", async () => {
  for (const value of ["25", "−12,345.67%", "(23,004)", "2027-06-01", "+3.5%", "1.5万元",
    "$95.00", "5-1/4%", "22:50:00", "1,000,000.55"]) {
    for (let i = 1; i < value.length; i++) {
      const prefix = "=".repeat(500 - i);
      const body = prefix + value + " end";
      const first = await page(body, {}, 500);
      assert.ok(first.endsWith(prefix + "\n… offset=" + prefix.length));
      assert.ok((await page(body, { offset: prefix.length }, 500)).endsWith(value + " end"));
    }
  }
});

test("search title and raw snippet caps do not manufacture smaller amounts", async () => {
  const row = {
    url: "https://example.org/fees",
    title: "x".repeat(126) + " -2500",
    snippet: "y".repeat(4076) + "\nAnnual fees: -2500000",
  };
  const response = await search({ query: "Annual fees" }, { search: ["keenable"], maxChars: 2000 },
    null, null, async () => [row]);
  assert.match(response, /Annual fees:/);
  assert.doesNotMatch(response, /-2/);
});

test("an offset inside a multi-digit physical page label restores it exactly once", async () => {
  const pdf = "\f".repeat(11) + "Report";
  const actual = await page({ pdf }, { offset: "[PDF p. 1".length });
  assert.ok(actual.endsWith("[PDF p. 12]\nReport"));
});

test("the advertised continuation starts at the number and loses no text", async () => {
  const prefix = "x".repeat(496) + " ";
  const amount = "-12,345.60%";
  const body = prefix + amount + " last";
  const first = await page(body, {}, 500);
  assert.ok(first.endsWith(prefix + "\n… offset=497"));
  assert.ok((await page(body, { offset: 497 }, 500)).endsWith(amount + " last"));
  assert.ok((await page(body, { offset: 500 }, 500)).endsWith(amount + " last"));
  assert.equal(clip(body, 501), prefix + "…");
});
