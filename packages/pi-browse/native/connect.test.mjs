import assert from "node:assert/strict";
import test from "node:test";
import { connect } from "../chrome/connect.js";

function event() {
  return { addListener(fn) { this.fire = fn; } };
}

test("MV3 reconnects without reusing the old port's responses or actions", async t => {
  const ports = [];
  const calls = [];
  const waiting = Promise.withResolvers();
  const connected = Promise.withResolvers();
  const old = globalThis.chrome;
  t.after(() => { globalThis.chrome = old; });
  globalThis.chrome = {
    runtime: {
      onStartup: event(),
      onInstalled: event(),
      connectNative(name) {
        assert.equal(name, "dev.pi_browse");
        const port = {
          onMessage: event(), onDisconnect: event(), replies: [],
          postMessage(reply) { this.replies.push(reply); },
        };
        ports.push(port);
        if (ports.length === 2) connected.resolve(port);
        return port;
      },
    },
    alarms: {
      onAlarm: event(),
      create(name) { this.name = name; },
    },
  };
  connect(async payload => {
    calls.push(payload);
    if (payload === "old") return waiting.promise;
    if (payload === "fail") throw Error("failure");
    return payload;
  });
  chrome.runtime.onStartup.fire();
  chrome.runtime.onInstalled.fire();
  assert.equal(ports.length, 1);
  const send = (port, id, payload) => port.onMessage.fire({ id, payload, deadline: Date.now() + 5000 });
  const first = ports[0];
  const slow = send(first, 1, "old");
  await send(first, 2, null);
  await send(first, 3, "fail");
  await first.onMessage.fire({ id: 4, payload: "expired", deadline: 0 });
  first.onDisconnect.fire();
  const second = await connected.promise;
  await send(second, 1, "new");
  waiting.resolve("too late");
  await slow;
  assert.deepEqual(first.replies, [{ id: 2, value: null }, { id: 3, error: "failure" }]);
  assert.deepEqual(second.replies, [{ id: 1, value: "new" }]);
  assert.deepEqual(calls, ["old", null, "fail", "new"]);

  second.onDisconnect.fire();
  chrome.alarms.onAlarm.fire({ name: chrome.alarms.name });
  assert.equal(ports.length, 3);
});
