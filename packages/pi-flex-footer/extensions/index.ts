import { homedir } from "node:os";
import { sep } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

function tokens(n: number) {
	if (n < 1_000) return String(n);
	if (n < 1_000_000) return (n / 1_000).toFixed(n < 10_000 ? 1 : 0) + "k";
	return (n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0) + "M";
}

function sessionStats(ctx: ExtensionContext) {
	let input = 0, output = 0, read = 0, write = 0, cost = 0;
	let hitRate: number | undefined;
	for (const entry of ctx.sessionManager.getEntries()) {
		const item = entry.type === "message" ? entry.message : entry;
		if (!("usage" in item) || !item.usage) continue;
		const u = item.usage;
		input += u.input;
		output += u.output;
		read += u.cacheRead;
		write += u.cacheWrite;
		cost += u.cost.total;
		if ("role" in item && item.role === "assistant") {
			const prompt = u.input + u.cacheRead + u.cacheWrite;
			hitRate = prompt ? 100 * u.cacheRead / prompt : undefined;
		}
	}
	const counts = [
		input && "↑" + tokens(input),
		output && "↓" + tokens(output),
		read && "R" + tokens(read),
		write && "W" + tokens(write),
		(read || write) && hitRate !== undefined && `CH${hitRate.toFixed(1)}%`,
	].filter(Boolean).join(" ");
	return { counts, cost, context: ctx.getContextUsage() };
}

// Keep fields such as "$0.000 (sub)" together unless one exceeds a whole row.
function wrapFields(fields: string[], width: number) {
	const rows: string[] = [];
	for (const field of fields) {
		const last = rows.length - 1;
		if (last >= 0 && visibleWidth(rows[last]) + 1 + visibleWidth(field) <= width) rows[last] += " " + field;
		else rows.push(...wrapTextWithAnsi(field, width));
	}
	return rows;
}

function usageFields(ctx: ExtensionContext, stats: ReturnType<typeof sessionStats>, auto: boolean) {
	const { model, modelRegistry, ui: { theme } } = ctx;
	const { counts, cost, context } = stats;
	const sub = model && (model.provider === "kimi-coding" ||
		(modelRegistry.isUsingOAuth(model) && modelRegistry.getProvider(model.provider)?.auth.oauth?.isSubscription));
	const percent = context?.percent;
	const used = percent === null ? "?" : (percent ?? 0).toFixed(1) + "%";
	const limit = tokens(context?.contextWindow ?? model?.contextWindow ?? 0);
	const color = (percent ?? 0) > 90 ? "error" : (percent ?? 0) > 70 ? "warning" : "dim";

	const fields = [];
	if (counts) fields.push(theme.fg("dim", counts));
	if (cost || sub) fields.push(theme.fg("dim", `$${cost.toFixed(3)}${sub ? " (sub)" : ""}`));
	fields.push(theme.fg(color, `${used}/${limit}${auto ? " (auto)" : ""}`));
	return fields;
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;

		ctx.ui.setFooter((tui, _theme, data) => {
			const sm = ctx.sessionManager;
			const home = homedir();
			const cwd = sm.getCwd();
			const path = cwd === home || cwd.startsWith(home + sep) ? "~" + cwd.slice(home.length) : cwd;
			let cache: { leaf: string | null; model: typeof ctx.model; stats: ReturnType<typeof sessionStats> };

			return {
				dispose: data.onBranchChange(() => tui.requestRender()),
				invalidate() {},
				render(width) {
					if (width < 1) return [];
					const { model } = ctx;
					// Session scans are expensive during streaming. Resize only changes layout.
					const leaf = sm.getLeafId();
					if (!cache || cache.leaf !== leaf || cache.model !== model) {
						cache = { leaf, model, stats: sessionStats(ctx) };
					}
					const branch = data.getGitBranch();
					const name = sm.getSessionName();
					const location = path + (branch ? ` (${branch})` : "") + (name ? ` • ${name}` : "");
					const dim = (s: string) => ctx.ui.theme.fg("dim", s);
					const auto = pi.getSettings().compaction?.enabled !== false;
					const lines = [dim(location), ...wrapFields(usageFields(ctx, cache.stats, auto), width)];

					const fields = [model?.id || "no-model"];
					if (model && data.getAvailableProviderCount() > 1) fields.unshift(`(${model.provider})`);
					const level = ctx.thinkingLevel ?? "off";
					if (model?.reasoning) fields.push(level === "off" ? "• thinking off" : `• ${level}`);

					const label = fields.join(" ");
					const last = lines.length - 1;
					const gap = width - visibleWidth(lines[last]) - visibleWidth(label);
					if (gap >= 2) lines[last] += " ".repeat(gap) + dim(label);
					else lines.push(...wrapFields(fields, width).map(dim));

					const statuses = [...data.getExtensionStatuses()].sort(([a], [b]) => a.localeCompare(b));
					if (statuses.length) lines.push(statuses.map(([, s]) => s.trim()).join(" "));
					return lines.map(line => truncateToWidth(line.replace(/[\r\n\t]/g, " "), width, "…"));
				},
			};
		});
	});
}
