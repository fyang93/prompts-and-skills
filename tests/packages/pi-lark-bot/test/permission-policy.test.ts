import test from "node:test";
import assert from "node:assert/strict";
import { missingBotPermissions } from "../../../../packages/pi-lark-bot/src/registration.ts";

const config = { brand: "feishu" as const, appId: "cli_test", appSecret: "private-secret" };

test("token policy errors are reported as safe structured diagnostics, not missing permissions", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ code: 21001, msg: "private-secret", token: "private-token" }));
  const failures: unknown[] = [];
  const result = await missingBotPermissions(config, new AbortController().signal, failure => failures.push(failure));
  assert.equal(result, undefined);
  assert.deepEqual(failures, [{ stage: "token", code: 21001 }]);
  assert.doesNotMatch(JSON.stringify(failures), /private-secret|private-token/);
});

test("network and scope failures do not report granted permissions or leak response bodies", async (t) => {
  const failures: unknown[] = [];
  let n = 0;
  t.mock.method(globalThis, "fetch", async () => ++n === 1
    ? Response.json({ code: 0, tenant_access_token: "private-token" })
    : Response.json({ code: 212100, msg: "private-secret" }));
  assert.equal(await missingBotPermissions(config, new AbortController().signal, failure => failures.push(failure)), undefined);
  assert.deepEqual(failures, [{ stage: "scopes", code: 212100 }]);
});
