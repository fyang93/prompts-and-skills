// Run inside a disposable checkout with the candidate module in ./meter.mjs.
import { totalCents } from "./meter.mjs";
import assert from "node:assert/strict";
import test from "node:test";

const event = (account, id, cents) => ({ account, id, cents });
const first = event("a", "x", 31);
const second = event("b", "x", 19);

test("replays anywhere, including cloned records", () => {
  assert.equal(totalCents([first, event("a", "y", 4), { ...first }, first]), 35);
});

test("different accounts have independent IDs", () => {
  assert.equal(totalCents([first, second, first, second]), 50);
});

test("account and event IDs can contain delimiters", () => {
  const a = event("a:b", "c", 11);
  const b = event("a", "b:c", 13);
  assert.equal(totalCents([a, b, a, b]), 24);
});

test("order and replay count do not change totals across batches", () => {
  const base = Array.from({ length: 91 }, (_, i) => event(String(i % 7), String(i % 13), i + 1));
  for (const n of [1, 17, 91]) {
    const events = base.slice(0, n);
    const replay = events.filter((_, i) => i % 3 === 0).map(e => ({ ...e }));
    assert.equal(totalCents([...replay, ...events.reverse(), ...replay]), n * (n + 1) / 2);
  }
});
