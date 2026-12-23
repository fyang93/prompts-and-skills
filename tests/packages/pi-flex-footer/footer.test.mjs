import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { visibleWidth } from "@earendil-works/pi-tui";
import footer from "../../../packages/pi-flex-footer/extensions/index.ts";

function setup() {
	const colors = { dim: 2, warning: 33, error: 31 };
	const statuses = new Map([
		["wake", "wake in 10m"],
		["build", "\x1b[32m构建成功 build-1234567890\x1b[0m"],
	]);
	const data = {
		onBranchChange: () => () => {},
		getGitBranch: () => "feature/long-branch-name",
		getExtensionStatuses: () => statuses,
		getAvailableProviderCount: () => 2,
	};
	let component;
	let scans = 0;
	const ctx = {
		mode: "tui",
		model: { provider: "one", id: "model", reasoning: true },
		modelRegistry: { isUsingOAuth: () => false },
		thinkingLevel: "high",
		getContextUsage: () => ({ percent: 50, contextWindow: 128000 }),
		sessionManager: {
			getCwd: () => "/workspace/项目/long-directory",
			getSessionName: () => "review-session-with-long-name",
			getLeafId: () => "same-leaf",
			getEntries: () => { scans++; return []; },
		},
		ui: {
			theme: { fg: (color, s) => `\x1b[${colors[color]}m${s}\x1b[0m` },
			setFooter: create => { component = create({}, ctx.ui.theme, data); },
		},
	};
	footer({
		on: (event, start) => { if (event === "session_start") start({}, ctx); },
		getSettings: () => ({}),
	});
	return { ctx, render: width => component.render(width), scans: () => scans };
}

test("location, usage, model and sorted statuses survive narrow widths and restore exactly", () => {
	const { render } = setup();
	const wide = render(100).map(plain);
	assert.equal(wide.length, 3);
	assert.equal(wide[0], "/workspace/项目/long-directory (feature/long-branch-name) • review-session-with-long-name");
	assert.match(wide[1], /^50\.0%\/128k \(auto\) +\(one\) model • high$/);
	assert.equal(wide[2], "构建成功 build-1234567890 wake in 10m");

	const content = rows => rows.join("").replaceAll(" ", "");
	for (let width = 2; width < 100; width++) {
		const rows = render(width);
		assert.ok(rows.every(row => visibleWidth(row) <= width));
		assert.equal(content(rows.map(plain)), content(wide), `width ${width}`);
	}
	assert.deepEqual(render(100).map(plain), wide);
});

test("context updates on the same leaf and model without rescanning usage history", () => {
	const { ctx, render, scans } = setup();
	assert.match(render(100)[1], /^\x1b\[2m50\.0%\/128k/);
	ctx.getContextUsage = () => ({ percent: 75, contextWindow: 128000 });
	assert.match(render(100)[1], /^\x1b\[33m75\.0%\/128k/);
	ctx.getContextUsage = () => ({ percent: 92, contextWindow: 64000 });
	assert.match(render(100)[1], /^\x1b\[31m92\.0%\/64k/);
	ctx.getContextUsage = () => ({ percent: null, contextWindow: 64000 });
	assert.match(render(100)[1], /^\x1b\[2m\?\/64k/);
	assert.equal(scans(), 1);
	ctx.sessionManager.getLeafId = () => "next-leaf";
	render(100);
	assert.equal(scans(), 2);
});

test("model source, thinking level and no-model state stay live", () => {
	const { ctx, render } = setup();
	const label = () => plain(render(100)[1]);
	assert.match(label(), /\(one\) model • high$/);
	ctx.model = { ...ctx.model, provider: "two" };
	ctx.thinkingLevel = "off";
	assert.match(label(), /\(two\) model • thinking off$/);
	ctx.model = undefined;
	assert.match(label(), /  no-model$/);
});
