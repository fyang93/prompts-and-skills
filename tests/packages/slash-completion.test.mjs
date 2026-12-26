import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { CombinedAutocompleteProvider } from "@earendil-works/pi-tui";

const commands = [];
const profile = mkdtempSync(join(tmpdir(), "pi-completion-"));
const originalEnv = process.env;
let provider;
const noop = () => {};
const peerEvents = {};

before(async () => {
  process.env = { ...originalEnv, PI_CODING_AGENT_DIR: profile };
  delete process.env.PI_SESSION_ENTRY;
  for (const entry of [
    "goal/extensions", "codex/src", "lark/src", "peer/extensions",
    "browse/src", "search", "wake/extensions",
  ]) {
    const { default: register } = await import(`../../packages/pi-${entry}/index.ts`);
    await register({
      registerCommand(name, command) { commands.push({ name, ...command }); },
      registerTool: noop, registerMessageRenderer: noop, registerFlag: noop, getFlag: noop,
      on(event, handler) {
        if (entry === "peer/extensions") peerEvents[event] = handler;
      },
    });
  }
  provider = new CombinedAutocompleteProvider(commands, profile);
  // Only peer needs a live TUI to offer completions. Never start account integrations.
  await peerEvents.session_start({ reason: "startup" }, {
    mode: "tui", isProjectTrusted: () => true,
    sessionManager: { getSessionId: () => "test", getSessionFile: () => join(profile, "test.jsonl") },
  });
});

after(() => {
  peerEvents.session_shutdown?.({ reason: "quit" });
  process.env = originalEnv;
  rmSync(profile, { recursive: true, force: true });
});

function suggest(input) {
  return provider.getSuggestions([input], 0, input.length, { signal: new AbortController().signal });
}

function complete(input, suggestions, value, expected) {
  const item = suggestions?.items.find(item => item.value === value);
  assert.ok(item, `Expected ${value} for ${JSON.stringify(input)}`);
  const result = provider.applyCompletion([input], 0, input.length, item, suggestions.prefix);
  assert.deepEqual(result.lines, [expected]);
  assert.equal(result.cursorCol, expected.length);
}

const subcommands = {
  goal: ["resume", "clear"],
  codex: ["credits", "fast", "reset"],
  lark: ["link", "push", "help"],
  peer: ["name ", "leave"],
};

for (const name of [...Object.keys(subcommands), "setup-browse", "setup-search", "wake"]) {
  test(`Pi completes /${name} by name`, async () => {
    const input = "/" + name.slice(0, -1);
    complete(input, await suggest(input), name, `/${name} `);
  });
}

for (const [name, values] of Object.entries(subcommands)) {
  test(`Pi discovers and inserts /${name} subcommands`, async () => {
    const start = `/${name} `;
    const menu = await suggest(start);
    for (const value of values) {
      complete(start, menu, value, start + value);
      const partial = start + value.slice(0, 2);
      const filtered = await suggest(partial);
      assert.deepEqual(filtered?.items.map(item => item.value), [value]);
      complete(partial, filtered, value, start + value);
    }
  });
}

test("Pi leaves free text, aliases and inline slash commands alone", async () => {
  for (const input of [
    "/goal 修好测试", "/goal resume work on docs", "/goal clearclutter",
    "/peer name Alice", "/codex fast mode", "/lark push message", "请解释 /goal re",
  ]) {
    assert.equal(await suggest(input), null, input);
  }
});
