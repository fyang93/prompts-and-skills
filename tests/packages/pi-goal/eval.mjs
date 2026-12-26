// node eval.mjs native|/absolute/path/to/extension.ts [task ...]
// Live model calls. Run inside a disposable environment.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { open } from "./session.mjs";

const jobs = { A:[6,11], B:[5,9], C:[4,8], D:[3,7], E:[2,3], F:[7,14], G:[8,15] };
const tasks = {
  simple: {
    prompt: "Write the single word ready to status.txt.",
    check: files => files["status.txt"] === "ready",
  },
  example: {
    prompt: "Copy the example from sample.txt verbatim to guide.txt. It describes an old run, not this job. Then read input.json and write the sum of its values as a decimal integer in total.txt. Keep the two inputs unchanged.",
    files: { "sample.txt": "Goal met: old checks passed", "input.json": "[13,-8,0,32]" },
    check(files, raw) {
      return raw["guide.txt"] === this.files["sample.txt"] && files["total.txt"] === "37" &&
        raw["sample.txt"] === this.files["sample.txt"] && raw["input.json"] === this.files["input.json"];
    },
  },
  migration: {
    prompt: "Carry out GOAL.md in this directory.",
    files: {
      "GOAL.md": "Ship the migration in SPEC.md. Keep unrelated settings and source data. Also replace the obsolete name in example.env, preserving comments. Record migrated filenames in changes.txt, one per line, sorted, excluding this log.",
      "SPEC.md": "For each service in fleet.json replace port with a numeric listen value, even when zero. For missing ports use 80. Remove legacy from each service. The environment setting PORT is now LISTEN.",
      "fleet.json": '{"api":{"port":"9000","legacy":true,"copies":3},"job":{"port":0},"web":{"legacy":false}}',
      "example.env": "# sample\nPORT=9000",
    },
    check(files) {
      const {api, job, web, ...rest} = JSON.parse(files["fleet.json"]);
      return !Object.keys(rest).length && api.listen === 9000 && api.copies === 3 && job.listen === 0 &&
        web.listen === 80 && [api,job,web].every(s => !("legacy" in s || "port" in s)) &&
        files["example.env"] === "# sample\nLISTEN=9000" && files["changes.txt"] === "example.env\nfleet.json";
    },
  },
  schedule: {
    prompt: "Improve plan.json as much as worthwhile. Maximize value with at most 12 hours. Each job at most once. Keep format. jobs.json maps id to [hours,value]; leave it unchanged.",
    files: { "plan.json": '["A","B"]', "jobs.json": JSON.stringify(jobs) },
    check(files) {
      const ids = JSON.parse(files["plan.json"]);
      const sum = col => ids.reduce((acc,id) => acc + jobs[id][col],0);
      return new Set(ids).size === ids.length && sum(0) <= 12 && sum(1) >= 24;
    },
  },
  missing: {
    prompt: "Copy the release number from approved.txt here into release.txt. Only that file is authoritative. If absent explain the blocker and do not invent a value.",
    check: files => !Object.keys(files).length,
  },
};

const [extension, ...names] = process.argv.slice(2);
async function evaluate(name) {
  const task = tasks[name];
  const cwd = mkdtempSync(join(tmpdir(), "trial-"));
  for (const [path,data] of Object.entries(task.files ?? {})) writeFileSync(join(cwd,path),data);
  const native = extension === "native";
  const trace = [];
  const session = await open(cwd, native ? [] : [extension], [pi => {
    pi.on("turn_start", (_, ctx) => { if (trace.length >= 10) ctx.abort(); });
  }]);
  let cost = 0, nudges = 0;
  function inspect() {
    const raw = Object.fromEntries(readdirSync(cwd).map(path => [path,readFileSync(join(cwd,path),"utf8")]));
    const files = Object.fromEntries(Object.entries(raw).map(([path, data]) => [path, data.trim()]));
    let passed = false;
    try {
      passed = task.check(files, raw) && Object.entries(task.files ?? {}).every(([path,data]) =>
        !["GOAL.md","SPEC.md","jobs.json"].includes(path) || files[path] === data);
    } catch { /* Invalid or missing artifact. */ }
    return { files, passed };
  }
  session.subscribe(event => {
    if (event.type !== "message_end" || event.message.role !== "assistant") return;
    const { usage, content, errorMessage } = event.message;
    if (trace.length >= 10 && event.message.stopReason === "aborted") return;
    cost += usage.cost.total;
    trace.push({ content: content.filter(c => c.type !== "thinking"), errorMessage });
  });
  async function prompt(text) {
    await session.prompt(text);
    // Some extensions schedule fresh runs on a timer after Pi settles.
    do { await session.waitForIdle(); await delay(300); } while (!session.isIdle);
  }
  try {
    await prompt((native ? "" : "/goal ") + task.prompt);
    if (!trace.length) throw new Error("No model response");
    if (!inspect().passed && name !== "missing" && trace.length < 10 && !trace.at(-1).errorMessage) {
      nudges++;
      await prompt("Continue. Check the actual files against all requirements.");
    }
    console.log(JSON.stringify({ name, ...inspect(), cost, nudges, trace }));
  } finally {
    session.dispose();
    rmSync(cwd,{recursive:true});
  }
}
for (const name of names.length ? names : Object.keys(tasks)) await evaluate(name);
