import test from "node:test";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { permissionInstructions } from "../../../../packages/pi-lark/src/registration.ts";
import { connectBot, requestBotPermissions } from "../../../../packages/pi-lark/src/setup.ts";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

const originalFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = originalFetch; });

function context(onRender: (text: string) => void) {
  return { ui: {
    select() { assert.fail("no menu before the QR code"); },
    custom(factory: any) {
      return new Promise((resolve) => {
        const component = factory({
          requestRender() { onRender(component.render(4000).join("\n")); },
        }, {}, {}, resolve);
      });
    },
  } } as unknown as ExtensionCommandContext;
}

test("malformed registration cannot replace a working bot", async () => {
  const controller = new AbortController();
  let calls = 0, rendered = "";
  globalThis.fetch = async () => Response.json(++calls === 1
    ? { verification_uri_complete: "https://open.feishu.cn/verify", device_code: "device" }
    : { client_id: "invalid", client_secret: "private-secret" });
  const result = await connectBot(context(text => {
    rendered = text;
    if (text.includes("授权失败")) controller.abort();
  }), controller.signal);
  assert.equal(result, undefined);
  assert.match(rendered, /授权失败/);
  assert.doesNotMatch(rendered, /private-secret/);
});

test("new and existing bot setup use QR only, forwarding a verified scanner when available", async () => {
  for (const choice of [0, 1]) {
    const adminId = choice === 0 ? "ou_scanner" : undefined;
    let calls = 0, rendered = "";
    globalThis.fetch = async () => Response.json(++calls === 1
      ? { verification_uri_complete: "https://open.feishu.cn/verify", device_code: "device" }
      : { client_id: "cli_test", client_secret: "private-secret", user_info: { open_id: adminId } });
    const result = await connectBot(context((text) => { rendered = text; }), new AbortController().signal);
    assert.deepEqual(result, { appId: "cli_test", appSecret: "private-secret", brand: "feishu",
      ...(adminId ? { adminId } : {}) });
    assert.match(rendered, /扫码创建或连接机器人/);
    assert.match(rendered, /管理员/);
    assert(!rendered.includes("createOnly=true"));
    assert.doesNotMatch(rendered, /private-secret/);
  }
});

test("permission device flow verifies grants with original credentials", async () => {
  const config = { brand: "lark" as const, appId: "cli_test", appSecret: "private-secret" };
  const missing = ["im:message:update"];
  const required = new URL(permissionInstructions(config).split("\n")[1]!).searchParams.get("scopes")!.split(",");
  let screen = "", calls = 0;
  globalThis.fetch = async (input, init) => {
    calls++;
    const url = String(input);
    if (url.includes("/oauth/")) return Response.json(calls === 1
      ? { verification_uri_complete: "https://open.larksuite.com/verify", device_code: "device" }
      : { client_id: config.appId, client_secret: "new-secret", user_info: { open_id: "ou_other" } });
    if (url.includes("tenant_access_token")) {
      assert.deepEqual(JSON.parse(String(init?.body)), { app_id: config.appId, app_secret: config.appSecret });
      return Response.json({ code: 0, tenant_access_token: "token" });
    }
    return Response.json({ code: 0, data: { scopes: required.map(scope_name => ({ scope_name, grant_status: 1 })) } });
  };
  const result = await requestBotPermissions(context(text => { screen = text; }), config, missing, new AbortController().signal);
  assert.deepEqual(result, []);
  const url = new URL(screen.match(/https:\/\/\S+/)![0]);
  assert.equal(url.pathname, "/verify");
  assert.equal(url.searchParams.get("clientID"), config.appId);
  assert.equal(url.searchParams.has("createOnly"), false);
  assert.deepEqual(JSON.parse(gunzipSync(Buffer.from(url.searchParams.get("addons")!, "base64url")).toString()),
    { preset: false, scopes: { tenant: missing, user: [] } });
  assert.doesNotMatch(screen, /private-secret|new-secret/);
});

test("failed or cancelled permission flow never checks or replaces credentials", async () => {
  for (const cancel of [false, true]) {
    const config = { brand: "feishu" as const, appId: "cli_test", appSecret: "private-secret", adminId: "ou_owner" };
    const original = { ...config };
    const controller = new AbortController();
    let calls = 0, component: any;
    globalThis.fetch = async () => {
      calls++;
      return Response.json(calls === 1
        ? { verification_uri_complete: "https://open.feishu.cn/verify", device_code: "device" }
        : { client_id: "cli_wrong", client_secret: "new-secret", user_info: { open_id: "ou_other" } });
    };
    const ctx = context(() => {});
    ctx.ui.custom = (async (factory: any) => new Promise(resolve => {
      component = factory({ requestRender() { if (cancel) controller.abort(); } }, {}, {}, resolve);
    })) as typeof ctx.ui.custom;
    const promise = requestBotPermissions(ctx, config, ["scope"], controller.signal);
    if (!cancel) {
      await new Promise(resolve => setTimeout(resolve, 20));
      component.handleInput("\x1b");
    }
    assert.deepEqual(await promise, ["scope"]);
    assert.deepEqual(config, original);
    assert.equal(calls, cancel ? 1 : 2);
  }
});

test("rechecks after a failed device flow, reports safe diagnostics and clears them on success", async () => {
  const config = { brand: "feishu" as const, appId: "cli_test", appSecret: "private-secret", adminId: "ou_owner" };
  const required = new URL(permissionInstructions(config).split("\n")[1]!).searchParams.get("scopes")!.split(",");
  const diagnostics: unknown[] = [];
  let component: any, phase = 0, screen = "";
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("/oauth/")) throw new Error("private-secret");
    if (url.includes("tenant_access_token")) {
      assert.deepEqual(JSON.parse(String(init?.body)), { app_id: config.appId, app_secret: config.appSecret });
      return phase++ === 0 ? Response.json({ code: 12345, msg: "private-secret" })
        : Response.json({ code: 0, tenant_access_token: "private-token" });
    }
    return Response.json({ code: 0, data: { scopes: required.map(scope_name => ({ scope_name, grant_status: 1 })) } });
  };
  const ctx = context(() => {});
  ctx.ui.custom = (async (factory: any) => new Promise(resolve => {
    component = factory({ requestRender() { screen = component.render(200).join("\n"); } }, {}, {}, resolve);
  })) as typeof ctx.ui.custom;
  const result = requestBotPermissions(ctx, config, ["scope"], new AbortController().signal, value => diagnostics.push(value));
  await new Promise(resolve => setImmediate(resolve));
  component.handleInput("\r");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(diagnostics, [{ stage: "token", code: 12345 }]);
  assert.match(screen, /暂时无法查询权限/);
  assert.doesNotMatch(screen + JSON.stringify(diagnostics), /private-secret|private-token/);
  component.handleInput("\r");
  assert.deepEqual(await result, []);
  assert.deepEqual(diagnostics, [{ stage: "token", code: 12345 }, undefined]);
  assert.equal(config.adminId, "ou_owner");
});

test("21001 ends the permission dialog immediately and stops polling", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const config = { brand: "feishu" as const, appId: "cli_test", appSecret: "secret" };
  const diagnostics: unknown[] = [];
  let checks = 0;
  globalThis.fetch = async input => {
    if (String(input).includes("/oauth/")) throw new Error("unavailable");
    checks++;
    return Response.json({ code: 21001, msg: "private-secret" });
  };
  const promise = requestBotPermissions(context(() => {}), config, ["scope"], new AbortController().signal,
    value => diagnostics.push(value));
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(5000);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(5000);
  assert.equal(checks, 1);
  assert.equal(await promise, undefined);
  assert.deepEqual(diagnostics, [{ stage: "token", code: 21001 }]);
});

test("automatic recheck continues after device refusal", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const config = { brand: "feishu" as const, appId: "cli_test", appSecret: "secret" };
  const required = new URL(permissionInstructions(config).split("\n")[1]!).searchParams.get("scopes")!.split(",");
  globalThis.fetch = async input => String(input).includes("/oauth/")
    ? Response.json({ error: "access_denied" }, { status: 400 })
    : String(input).includes("tenant_access_token") ? Response.json({ code: 0, tenant_access_token: "token" })
    : Response.json({ code: 0, data: { scopes: required.map(scope_name => ({ scope_name, grant_status: 1 })) } });
  const promise = requestBotPermissions(context(() => {}), config, ["scope"], new AbortController().signal);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(5000);
  assert.deepEqual(await promise, []);
});

test("shutdown aborts QR setup and discards the configuration", async () => {
  const controller = new AbortController();
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({ verification_uri_complete: "https://open.feishu.cn/verify", device_code: "device" });
  };
  const ctx = context(() => controller.abort());
  assert.equal(await connectBot(ctx, controller.signal), undefined);
  assert.equal(calls, 1);
});
