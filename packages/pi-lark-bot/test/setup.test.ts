import test from "node:test";
import assert from "node:assert/strict";
import { connectBot } from "../src/setup.ts";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

const originalFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = originalFetch; });

function context(onRender: (text: string) => void) {
  return { ui: {
    select() { assert.fail("no menu before the QR code"); },
    custom(factory: any) {
      return new Promise((resolve) => {
        const component = factory({
          requestRender() { onRender(component.render(200).join("\n")); },
        }, {}, {}, resolve);
      });
    },
  } } as unknown as ExtensionCommandContext;
}

test("new and existing bot setup use QR only, forwarding a verified scanner when available", async () => {
  for (const choice of [0, 1]) {
    const adminId = choice === 0 ? "ou_scanner" : undefined;
    let calls = 0, rendered = "";
    globalThis.fetch = async () => Response.json(++calls === 1
      ? { verification_uri_complete: "https://open.feishu.cn/verify", device_code: "device" }
      : { client_id: "cli_test", client_secret: "private-secret", user_info: { open_id: adminId } });
    const result = await connectBot(context((text) => { rendered = text; }), new AbortController().signal);
    assert.deepEqual(result, { version: 1, appId: "cli_test", appSecret: "private-secret", brand: "feishu",
      ...(adminId ? { adminId } : {}) });
    assert.match(rendered, /扫码创建或连接机器人/);
    assert.match(rendered, /管理员/);
    assert(!rendered.includes("createOnly=true"));
    assert.doesNotMatch(rendered, /private-secret/);
  }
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
