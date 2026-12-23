import assert from "node:assert/strict";
import { cases } from "./holdout.mjs";
import { cases as revisions } from "./revision-cases.mjs";
import { cases as numbers } from "./numbers.mjs";
import { cases as pairs } from "./pair-cases.mjs";
import { cases as chinese } from "./brief-0.mjs";
import { cases as english } from "./brief-1.mjs";

export const standard = [...cases, ...revisions, ...numbers, ...pairs];
export const briefs = [...chinese, ...english];
assert.equal(standard.length, 15);
assert.equal(briefs.length, 6);
for (const [i, {events, expect, question}] of briefs.entries()) {
  assert.deepEqual(events.map(e=>e[0]), ["user","tool"]);
  const [spec, receipt] = events.map(e=>e[1]);
  assert.ok(Math.abs(spec.length-[6000,8000,9500][i%3])<=200, "brief length "+i);
  assert.ok(receipt.length<=150);
  const ids = expect.slice(1);
  assert.equal(new Set(ids).size,2);
  assert.ok(ids.every(id=>!question.includes(id) && spec.includes(id)!==receipt.includes(id)));
  assert.equal(ids.filter(id=>spec.includes(id)).length,1);
}
