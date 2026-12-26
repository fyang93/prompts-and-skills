import assert from "node:assert/strict";
import test from "node:test";
import { creditKey, decodeCredits } from "../../../../packages/pi-codex/src/credits.ts";
import { apiSegment } from "../../../../packages/pi-codex/src/quota.ts";

test("saved grants are bound to account, organization and period", async () => {
	const key = creditKey("acct", benefit);
	const json = JSON.stringify({ key, manual: true, checkedAt: Date.now(), grants: [{ cents: 5670, issuedCents: 10000, expiresAt: benefit.expiresAt }] });
	assert.equal(decodeCredits("acct", benefit, json).snapshot?.grants[0].cents, 5670);
	assert.equal(decodeCredits("other", benefit, json).snapshot, undefined);
	assert.equal(decodeCredits("acct", { ...benefit, org: "org-other" }, json).snapshot, undefined);
	assert.equal(decodeCredits("acct", { ...benefit, expiresAt: benefit.expiresAt + 1 }, json).snapshot, undefined);
	assert.equal(decodeCredits("acct", benefit, json.replace("5670", "10001")).snapshot, undefined);
	assert.equal(decodeCredits("acct", benefit, json).stale, false);
	assert.equal(decodeCredits("acct", benefit, json.replace('"manual":true,', '')).snapshot, undefined);
	assert.equal(decodeCredits("acct", benefit, json.replace('"issuedCents":10000,', '')).snapshot, undefined);
	const expired = JSON.stringify({ ...JSON.parse(json), checkedAt: Date.now() - 301000 });
	assert.equal(decodeCredits("acct", benefit, expired).stale, true);
});

const benefit = { org: "org-ok", expiresAt: Date.now() + 86400000 };

test("failed verification never presents an old balance as current, including on narrow screens", () => {
	const now = Date.now();
	const credits = { ...benefit, stale: true, snapshot: { checkedAt: now - 60000, grants: [{ cents: 9658, issuedCents: 10000, expiresAt: null }] } };
	for (const mode of ["bar", "balance", "summary", "compact"] as const)
		assert.equal(apiSegment(credits, now, mode).plain, "Credit ?");
	assert.match(apiSegment(credits, now).plain, /\$96\.58 as of .* \(stale\)/);
});
