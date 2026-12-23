import { join } from "node:path";
import { pathToFileURL } from "node:url";

function transcript(messages) {
  return messages.map(({ role, text }) => `[${role}] ${text}`).join("\n\n");
}

// Fixed-schedule Tier 1 only: acp-kernel recommends, folds and renders.
// Not its live nudge policy, multi-tier distillation or retrieval.
// https://github.com/ranxianglei/billion-context/tree/25e98b52ad5ebb42e57588cb170bcb9d1e1d4f3e/kernel
export async function kernel({ events, complete, base }) {
  const acp = await import(pathToFileURL(join(base, "billion-context/kernel/src/index.ts")).href);
  const countTokens = acp.estimateTokensFast; // Same ceil(chars / 4) as Pi for text.
  const core = acp.createCore({ countTokens });
  const config = acp.defaultConfig(272000, { preserveRecentTokens: 4096 });
  // The fixture supplies tool results, not paired calls or tool names.
  const messages = events.map(([role, text], i) => ({
    id: `event-${i}`,
    role,
    text,
    contentType: role === "tool" ? "tool-result" : "text",
  }));
  const turn = {
    messages,
    config,
    tokenCountSource: "estimate",
    tokenCount: messages.reduce((n, m) => n + countTokens(m.text), 0),
  };
  const before = core.processTurn({ ...turn, state: acp.createInitialState() });

  // Combine adjacent recommendations, never bridge a protected last user message.
  const spans = [];
  for (const range of before.nudge.compressibleRanges) {
    const prev = spans.at(-1);
    if (prev && prev.endIndex + 1 === range.startIndex) {
      prev.endIndex = range.endIndex;
      prev.endRef = range.endRef;
    } else spans.push({ ...range });
  }
  if (!spans.length) throw new Error("acp-kernel found no eligible Tier 1 range");

  const { compressPhilosophy, howToCompressRules } = acp.defaultPrompts;
  const batch = spans.length > 1;
  const prompt = [
    compressPhilosophy,
    howToCompressRules,
    ...spans.map(
      ({ startRef, endRef, startIndex, endIndex }) =>
        `Historical range ${startRef}–${endRef}:\n` +
        transcript(before.messages.slice(startIndex, endIndex + 1)),
    ),
    batch
      ? acp.COMPRESS_TOOL.description + "\nReturn only the content string for the listed ranges, in order."
      : "Return only the summary text for the listed historical range.",
  ].join("\n\n");
  const content = await complete(prompt);
  if (typeof content !== "string") throw new TypeError("Expected a summary string");
  const ranges = batch
    ? acp.parseCompressArgs({ content }).ranges
    : [{ startRef: spans[0].startRef, endRef: spans[0].endRef, summary: content }];
  if (
    ranges.length !== spans.length ||
    ranges.some((r, i) => r.startRef !== spans[i].startRef || r.endRef !== spans[i].endRef)
  ) {
    throw new Error("acp-kernel summary did not cover the requested ranges");
  }

  const { state, result } = core.applyCompression({ messages, config, state: before.state, ranges });
  if (result.errors.length || result.blocksCreated !== ranges.length) {
    throw new Error(`acp-kernel incomplete fold: ${result.errors.join("; ")}`);
  }
  const after = core.processTurn({ ...turn, state });
  if (after.messages.filter(acp.isRenderedSummaryMessage).length !== result.blocksCreated) {
    throw new Error("acp-kernel did not render every folded block");
  }
  return { history: transcript(after.messages), cuts: 1 }; // One cut, possibly several blocks.
}
