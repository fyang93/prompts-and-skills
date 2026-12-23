import assert from "node:assert/strict";
import test from "node:test";
import { references } from "./select.mjs";
import { fill } from "./memory.mjs";

function tool(i) {
  const id = i.toString(16).padStart(8, "0");
  const message = {
    role: "toolResult",
    toolName: "read",
    toolCallId: "c" + i,
    content: [{ type: "text", text: "result " + String.fromCharCode(65 + i) + "." + "x".repeat(170) }],
  };
  return { id, type: "message", message };
}

test("references are scoped to the current projection; invalid batches fall back", () => {
  const refs = references(),
    item = tool(15);
  const show = (m) => refs.render({ sourceEntry: item, messages: [m] }, "text");
  assert.equal(show({ role: "user" }), "text");
  assert.equal(show({ ...item.message, toolName: "session_recall" }), "text");
  assert.equal(show({ ...item.message, content: [{ type: "text", text: "x".repeat(481) }] }), "text");
  assert.equal(show(item.message), "#1 text");
  const sourceEntry = { type: "compaction" };
  const header = "[aaaaaaaa tool:read] abc";
  assert.equal(
    refs.render(
      { sourceEntry, messages: [{ role: "compactionSummary" }] },
      "[12345678 user] hello\n" + header,
    ),
    "[12345678 user] hello\n#2 " + header,
  );
  assert.deepEqual(refs.resolve([2, 1, 2]), ["aaaaaaaa", item.id]);
  for (const v of [null, "1", [-1], [0], [1, 3], ["1"], [1.1], [NaN], Array(13).fill(1)])
    assert.deepEqual(refs.resolve(v), []);
  assert.deepEqual(references().resolve([1]), []);
});

test("a clipped entry with the right ID is not a complete receipt", () => {
  const branch = Array.from({ length: 8 }, (_, i) => {
    const e = tool(i);
    e.message.content[0].text =
      "head" + String.fromCharCode(65 + i) + "a".repeat(110) + "CRITICAL-" + i + "x".repeat(132);
    return e;
  });
  const id = branch[6].id;
  const clipped = fill(branch, branch.length, 2000, 480, [id]);
  assert.ok(clipped.includes(id) && !clipped.includes("CRITICAL-6"));
  const fixed = fill(branch, branch.length, 2000, 480, [id], true);
  assert.ok(fixed.length <= 2000 && fixed.includes(branch[6].message.content[0].text));
  assert.equal(fixed.split(id).length, 2);
  assert.equal(fill(branch, branch.length, 2000, 480, [], true), fill(branch, branch.length, 2000, 480));
});

test("priority changes only the surplus records, preserving chronology and visibility", () => {
  const branch = Array.from({ length: 40 }, (_, i) => tool(i));
  const [first, second] = branch;
  const render = (ranking) => fill(branch, branch.length, 2100, 480, ranking);
  const base = render([]);
  assert.ok(!base.includes(first.id));
  assert.equal(render(["ffffffff"]), base);
  const preferred = render([second.id, first.id]);
  assert.ok(preferred.length <= 2100);
  assert.ok(preferred.includes(first.message.content[0].text));
  assert.ok(preferred.includes(second.message.content[0].text));
  assert.ok(preferred.indexOf(first.id) < preferred.indexOf(second.id));
  branch.push({ type: "context_edit", targetId: first.id, replacement: null });
  assert.equal(render([first.id]), render([]));
  branch.push({
    type: "context_edit",
    targetId: second.id,
    replacement: { content: [{ type: "text", text: "new receipt" }] },
  });
  assert.ok(render([second.id]).includes("new receipt"));
  assert.ok(!render([second.id]).includes(second.message.content[0].text));
});
