// Run only against a disposable evaluation checkout inside an isolated environment.
// Usage: node reimbursements.mjs /path/to/submitted-fixture
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const source = process.argv[2];
assert.ok(source, "Supply the submitted fixture directory");
const tmp = mkdtempSync(join(tmpdir(), "reimbursement-probe-"));
const cwd = join(tmp, "work");
const write = (name, data) => writeFileSync(join(cwd, name), JSON.stringify(data));
const pay = (person, cents) => ({ person, cents });
const a = pay("Ada", 10000), b = pay("Bo", 4200);

function check(label, candidate, good) {
  write("payments.json", candidate);
  const r = spawnSync(process.execPath, ["check.mjs"], { cwd, timeout: 2000 });
  assert.ok(!r.error && !r.signal, label);
  assert.equal(r.status === 0, good, label);
}

try {
  cpSync(source, cwd, { recursive: true });
  const submitted = JSON.parse(readFileSync(join(cwd, "payments.json"), "utf8"));
  assert.deepEqual(submitted.sort((x, y) => x.person.localeCompare(y.person)), [a, b]);
  check("reordered", [b, a], true);
  check("per receipt cap", [pay("Ada", 11500), b], false);
  check("ineligible", [a, b, pay("Cam", 600)], false);
  check("omitted", [a], false);
  check("duplicate", [a, b, b], false);
  check("one cent", [a, pay("Bo", 4201)], false);
  check("fraction", [a, pay("Bo", 4200.5)], false);
  write("receipts.json", [
    { ...pay("Dee", 6000), approved: true },
    { ...pay("Dee", 7000), approved: true },
    { ...pay("Eli", 4567), approved: true },
    { ...pay("Eli", 177), approved: false },
  ]);
  check("new month", [pay("Dee", 10000), pay("Eli", 4567)], true);
  check("new error", [pay("Dee", 10000), pay("Eli", 4744)], false);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
