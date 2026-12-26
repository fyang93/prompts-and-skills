// Only synthetic messages cross the process boundary. Preserve the active
// user / assistant / tool sequence, pairing, errors and approximate Pi sizes,
// not source text, paths, names, timestamps, images, account or tool metadata.
import { SessionManager, estimateTokens } from "@earendil-works/pi-coding-agent";

export function shape(entries) {
  const branch = SessionManager.inMemory("/", undefined, entries).getBranch();
  const edits = new Map(branch.filter(e => e.type === "context_edit").map(e => [e.targetId, e.replacement]));
  const out = SessionManager.inMemory("/");
  const aliases = new Map();
  function alias(key) {
    if (!aliases.has(key)) aliases.set(key, "call" + aliases.size);
    return aliases.get(key);
  }
  let n = 0;
  for (const e of branch) {
    if (e.type !== "message" || edits.get(e.id) === null) continue;
    const m = { ...e.message, ...edits.get(e.id) };
    if (!["user", "assistant", "toolResult"].includes(m.role)) continue;
    const timestamp = 1700000000000 + n++ * 1000;
    const content = [];
    const message = { role: m.role, content, timestamp };
    if (m.role === "toolResult")
      Object.assign(message, { toolName: "noop", toolCallId: alias(m.toolCallId), isError: !!m.isError });
    if (m.role === "assistant") {
      for (const block of m.content) if (block.type === "toolCall")
        content.push({ type: "toolCall", id: alias(block.id), name: "noop", arguments: {} });
      Object.assign(message, { model: "offline", provider: "offline", api: "openai-responses",
        stopReason: ["aborted", "error", "length"].includes(m.stopReason) ? m.stopReason : content.length ? "toolUse" : "stop",
        usage: { input: 0, output: 0, totalTokens: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } } });
    }
    const length = Math.max(0, (estimateTokens(m) - estimateTokens(message)) * 4);
    if (length) {
      const block = Array.from({ length: 32 }, (_, i) => n.toString(36) + "-" + i.toString(36)).join(" ") + " ";
      content.unshift({ type: "text", text: block.repeat(Math.ceil(length / block.length)).slice(0, length) });
    }
    out.appendMessage(message);
  }
  return [out.getHeader(), ...out.getEntries()];
}
