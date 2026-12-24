import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserWarning, creditConnection, connectCredits, disconnectCredits, refreshCredits } from "../../../../packages/pi-codex/src/chrome.ts";

test("browser diagnostics distinguish failure stages without printing raw errors", () => {
	const messages = ["Browser client unavailable", "Chrome not connected", "Unknown browse operation.",
		"Platform sign-in required", "Platform organization mismatch", "sensitive string"]
		.map(message => browserWarning(Error(message)));
	assert.equal(new Set(messages).size, messages.length);
	assert.doesNotMatch(messages.join(" "), /sensitive string/);
});

test("only verified opt-in uses Pi Browse; failures, other accounts and disconnect hide balances", async t => {
	const dir = await mkdtemp(join(tmpdir(), "pi-plan-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	t.after(async () => {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		await rm(dir, { recursive: true, force: true });
	});
	const native = join(dir, "git/github.com/norepfy/pi-browse/native");
	await mkdir(native, { recursive:true });
	await writeFile(join(native,"client.mjs"), `
		let calls = 0;
		export async function request(cmd,signal,prepare) {
			if (cmd.op !== "platformCredits" || cmd.org !== "org-demo" || prepare || signal.aborted) throw Error();
			if (++calls > 1) throw Error("offline");
			return "Received State Balance Expires\\nDec 1, 2026 Available US$38.40 / US$100.00 -";
		}
	`);
	const benefit = {org:"org-demo", expiresAt: Date.now() + 86400000};
	const signal = AbortSignal.timeout(5000);
	const read = (account = "acct") => refreshCredits(account, benefit, signal);
	assert.deepEqual(await read(), benefit);
	await connectCredits("acct",benefit,signal);
	assert.doesNotMatch(await readFile(join(dir, "codex", "credits-connection"), "utf8"), /org-demo|acct|38.40/);
	assert.deepEqual(await read("other"), benefit);
	const verified = await read();
	assert.equal(verified.verified,true);
	assert.equal(verified.snapshot?.grants[0].cents,3840);
	assert.deepEqual(await read(),{...benefit, stale:true});
	await disconnectCredits();
	assert.equal(await creditConnection(),"");
	assert.deepEqual(await read(), benefit);

	const project = join(dir, "project/.pi/git/github.com/norepfy/pi-browse");
	const entry = join(project,"src/index.ts");
	await mkdir(join(project,"native"), {recursive:true});
	await writeFile(join(project,"native/client.mjs"), await readFile(join(native,"client.mjs")));
	await connectCredits("acct",benefit,signal,entry);
	assert.equal((await refreshCredits("acct",benefit,signal,undefined,entry)).verified,true);
	await disconnectCredits();
});
