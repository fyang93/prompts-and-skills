// Offline, synthetic cases only. Never pass private session history to a candidate.
// node recall-compare.mjs cases.jsonl <base-dir> <candidate-dir> validation|seal|<lock> [answers.jsonl]
// Cases: id, split (dev|validation|test), source, q, log (string[]), term, gold ("UNKNOWN" for abstention).
// Answers: id, lock, base, candidate. Run seal for the lock over inputs, this script and both
// dirs' recall.ts/history.ts. Pass that lock to run test once; retire the exposed cases afterward.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [file, base, candidate, mode, answers] = process.argv.slice(2);
assert.ok(mode, "recall-compare.mjs cases.jsonl base-extensions candidate-extensions validation|seal|<lock> [answers.jsonl]");
const lines = (text) => text.trim().split(/\r?\n/).map(line => JSON.parse(line));
const exact = (s) => s.trim().toLowerCase();
const normal = (s) => exact(s.normalize("NFKC")).replace(/\s+/gu, " ");
const required = (s) => typeof s === "string" && s.trim().length > 0;
const sha = (s) => createHash("sha256").update(s).digest("hex");
const input = readFileSync(file, "utf8");
const cases = lines(input);
const ids = new Set(), owners = new Map(), histories = [];
for (const { id, split, source, q, log, term, gold } of cases) {
  assert.ok([id, source, q, term, gold].every(required) && term.length <= 256);
  assert.ok(["dev", "validation", "test"].includes(split));
  assert.ok(Array.isArray(log) && log.length && log.every(required));
  assert.ok(!ids.has(id), "Duplicate case ID");
  ids.add(id);
  const history = normal(log.join("\n"));
  for (const key of ["source:" + normal(source), "question:" + normal(q), "history:" + sha(history)]) {
    assert.ok(!owners.has(key) || owners.get(key) === split, "Cross-split reuse: " + key.split(":")[0]);
    owners.set(key, split);
  }
  const words = history.match(/[\p{Script=Han}]|[^\p{Script=Han}\s]+/gu);
  const grams = new Set(words.slice(4).map((_, i) => words.slice(i, i + 5).join(" ")));
  for (const prior of histories) {
    if (prior.split === split || !grams.size) continue;
    const common = grams.intersection(prior.grams).size;
    assert.ok(common < 0.45 * (grams.size + prior.grams.size - common), "Near-duplicate histories across splits");
  }
  histories.push({ split, grams });
}

const dirs = [base, candidate].map(dir => resolve(dir));
const lock = sha(JSON.stringify([sha(input), sha(readFileSync(new URL(import.meta.url))),
  ...dirs.flatMap(dir => ["recall.ts", "history.ts"].map(name => sha(readFileSync(join(dir, name)))))]));
assert.ok(["validation", "test"].every(split => cases.some(c => c.split === split)), "Missing split");
if (mode === "seal") {
  console.log(lock);
  process.exit(0);
}
const split = mode === "validation" ? mode : "test";
if (split === "test") assert.equal(mode, lock, "Lock mismatch");
const selected = cases.filter(c => c.split === split);
const predictions = new Map();
if (answers) {
  for (const row of lines(readFileSync(answers, "utf8"))) {
    assert.ok(row.lock === lock && !predictions.has(row.id) && required(row.base) && required(row.candidate));
    predictions.set(row.id, row);
  }
  assert.ok(predictions.size === selected.length && selected.every(c => predictions.has(c.id)), "Incomplete pairs");
}

const tools = await Promise.all(dirs.map(async dir => {
  let tool;
  const { registerRecall } = await import(pathToFileURL(join(dir, "recall.ts")));
  registerRecall({ registerTool(t) { tool = t; } });
  return tool;
}));
const counts = { noMatch: 0, otherMessage: 0, sameMessage: 0, unknown: 0 };
const evidence = { wins: 0, losses: 0 };
const decisions = { wins: 0, losses: 0 };
function paired(counter, before, after) {
  if (before !== after) counter[after ? "wins" : "losses"]++;
}
const totals = tools.map(() => ({ chars: 0, covered: 0, ...(answers && { correct: 0, wrong: 0, abstained: 0 }) }));
for (const { id, log, term, gold } of selected) {
  const unknown = exact(gold) === "unknown";
  const contains = text => !unknown && exact(text).includes(exact(gold));
  const matches = log.filter(text => text.includes(term));
  counts[unknown ? "unknown" : !matches.length ? "noMatch" : matches.some(contains) ? "sameMessage" : "otherMessage"]++;
  const outputs = [];
  const correct = [];
  for (const [i, tool] of tools.entries()) {
    const branch = log.map((content, j) => ({
      type: "message", id: String(12345678 + j), message: { role: "user", content },
    }));
    const ctx = { sessionManager: { getBranch: () => branch } };
    const result = await tool.execute("qa", { query: term }, undefined, undefined, ctx);
    const text = result.content[0].text;
    outputs.push(text);
    totals[i].chars += text.length;
    totals[i].covered += Number(contains(text));
    if (answers) {
      const answer = exact(predictions.get(id)[i ? "candidate" : "base"]);
      correct.push(answer === exact(gold));
      if (correct[i]) totals[i].correct++;
      else if (answer === "unknown") totals[i].abstained++;
      else totals[i].wrong++;
    }
  }
  const signature = text => text.match(/^\[\d+ user\] offset=|^Older: before=.*$/gm) ?? [];
  assert.deepEqual(signature(outputs[0]), signature(outputs[1]), "Hit order or cursor changed");
  paired(evidence, ...outputs.map(contains));
  if (answers) paired(decisions, ...correct);
}
console.log(JSON.stringify({ split, lock, counts, base: totals[0], candidate: totals[1], evidence,
  ...(answers && { decisions }) }));
