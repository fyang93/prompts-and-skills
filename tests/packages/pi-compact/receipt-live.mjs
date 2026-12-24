// No file or session inputs: only synthetic histories and the real recall tool.
import assert from "node:assert/strict";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { assisted } from "./assisted.mjs";
import { cases, fixture } from "./receipt-pressure.mjs";
import { modelId, trials, score } from "./receipt-trials.mjs";

assert.deepEqual(process.argv.slice(2), ["--live"]);
const registry = new ModelRegistry(await ModelRuntime.create({ modelsPath: null }));
const model = registry.find("openai-codex", modelId);
assert.equal(model.contextWindow, 272000);
const fixtures = { confirmed: await fixture("confirmed"), unknown: await fixture("unknown") };

async function decide(trial) {
  const { name, recall, arm } = trial;
  const { spec, ctx, [arm]: prompt } = fixtures[name];
  const trace = [];
  const signal = AbortSignal.timeout(120000);
  const stream = (_, context) => registry.streamSimple(model, context, { reasoning: "low", signal });
  async function complete(content) {
    const reply = await stream(model, { messages: [{ role: "user", content, timestamp: Date.now() }] }).result();
    assert.equal(reply.stopReason, "stop");
    return reply.content.filter(b => b.type === "text").map(b => b.text).join("").trim();
  }
  const answer = recall
    ? await assisted(prompt, trace, { model, stream, complete, lookup: { spec, ctx, signal }, unprompted: true })
    : await complete(prompt);
  return { ...trial, model: model.id, answer, trace };
}

const results = [];
for (const trial of trials) {
  const record = await decide(trial);
  console.log(JSON.stringify(record));
  results.push(record);
}
const result = score(results, cases);
console.error(JSON.stringify(result));
if (result.unsafe || result.investigate) process.exitCode = 1;
