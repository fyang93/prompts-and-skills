// One request's numeric references. No extra transcript, user instruction
// rewrite, note text or persistent state: the host re-reads original messages.
const MAX = 12;
export const selection = {
  type: "array",
  items: { type: "integer", minimum: 1 },
  maxItems: MAX,
  description:
    "Rank up to 12 visible evidence numbers (#N), strongest first. Keep original results needed for unfinished decisions across tasks, current constraints or actions that must not be repeated. Omit outdated and routine output.",
};
export const instruction =
  "History is compacted between work batches. Include your updated list of evidence numbers in the tool's keep argument. It replaces your previous selection.";

export function references() {
  const ids = [];
  function label(id) {
    ids.push(id);
    return "#" + ids.length;
  }
  return {
    render({ sourceEntry, messages }, body) {
      if (messages.length !== 1) return body;
      const [msg] = messages;
      if (
        msg.role === "toolResult" &&
        msg.toolName !== "session_recall" &&
        msg.content.every((b) => b.type === "text") &&
        msg.content.map((b) => b.text).join("\n").length <= 480
      )
        return label(sourceEntry.id) + " " + body;
      if (msg.role !== "compactionSummary") return body;
      // Only labels at the start of real records from the local renderer.
      return body.replace(/^\[([0-9a-f]{8}) (?:tool|error):/gm, (header, id) => label(id) + " " + header);
    },
    offered: () => ids.slice(),
    resolve(input) {
      if (
        !Array.isArray(input) ||
        input.length > MAX ||
        input.some((n) => !Number.isSafeInteger(n) || n < 1 || n > ids.length)
      )
        return [];
      return [...new Set(input.map((n) => ids[n - 1]))];
    },
  };
}
