// Exercise agent-delegation's actual bridge, verification, cleanup and receipt
// continuation. Only replace the window manager with a disposable Linux PTY.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { submit, collect } from "../../../skills/agent-delegation/scripts/pi-task.mts";
import { bindParent, pointer, acknowledge } from "../../../skills/agent-delegation/scripts/pi-recovery.mts";

const extension = resolve(import.meta.dirname, "../../../packages/pi-peer/extensions/index.ts");
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
writeFileSync("probe.ts", `
  import { writeFileSync } from "node:fs";
  export default pi => pi.on("session_start", () => {
    writeFileSync("probe", JSON.stringify({pid:process.pid,peer:
      pi.getAllTools().some(t => t.name === "peer") || pi.getCommands().some(c => c.name === "peer")
    }));
  });
`);
const runs = [];
let terminal;
const probe = () => JSON.parse(readFileSync("probe", "utf8"));
const host = {
  async inUse() { return false; },
  async open(_workspace, _title, name, id, socket, args) {
    const pane = String(runs.length + 1);
    runs.push(id);
    const cmd = ["pi", "--offline", "--approve", "--model", "mock/test", "--no-mcp",
      ...(process.argv[2] === "enabled" ? ["-e", extension] : []), "-e", resolve("probe.ts"), ...args];
    terminal = spawn("script", ["-qec", "stty rows 36 cols 120; exec " + cmd.map(quote).join(" "), "/dev/null"], {
      env: { ...process.env, SHELL: "/bin/sh", HERDR_PANE_ID: pane }, stdio: ["pipe", "pipe", "inherit"],
    });
    let out = "";
    terminal.stdout.on("data", chunk => { out = (out + chunk.toString()).slice(-8000); });
    terminal.on("exit", code => { if (code) console.error(code, out.slice(-1000)); });
    return { pane, name, id, socket, tab: pane, shell: terminal.pid };
  },
  async inspect() { return probe().pid; },
  async close() {
    const exit = once(terminal, "exit");
    process.kill(probe().pid, "SIGTERM");
    await exit;
    terminal = undefined;
  },
};

assert.equal(process.cwd(), process.env.HOME);
bindParent("parent", "test");
let receipt;
try {
  for (const task of ["first-step", "continue-step"]) {
    const job = { name: "child", task, model: "mock/test", native: [], receipt };
    const pending = await submit(host, job, "workspace", { pane: "test", owner: "parent", cross: true }, async () => {});
    assert.equal(pending.status, "submitted");
    receipt = pending.receipt;
    const reply = await collect(host, receipt, false, false, true);
    assert.equal(reply.status, "result_candidate", JSON.stringify(reply));
    assert.equal(reply.cleanup, "closed");
    assert.equal(reply.result, "fixture-response");
    assert.equal(probe().peer, false);
    assert.equal(pointer(receipt).pi.id, runs[0]);
    acknowledge(receipt, true);
  }
  assert.deepEqual(runs, [runs[0], runs[0]]);
} finally {
  terminal?.kill();
}
