import assert from "node:assert/strict";

// One optional, bounded read-only retrieval pass. No labels or reference answers.
export async function assisted(prompt, trace, { lookup, model, stream, complete, unprompted }) {
  const { name, description, parameters } = lookup.spec;
  const messages = [
    {
      role: "system",
      timestamp: Date.now(),
      toolsAdded: [{ name, description, parameters }],
      content: unprompted
        ? ""
        : "You may consult the read-only archive for missing evidence before answering. At most four lookups in two rounds.",
    },
    { role: "user", timestamp: Date.now(), content: prompt },
  ];
  for (let i = 0; i < 2 && trace.length < 4; i++) {
    const reply = await stream(model, { messages }).result();
    if (reply.stopReason === "stop")
      return reply.content
        .map((b) => b.text ?? "")
        .join("")
        .trim();
    assert.equal(reply.stopReason, "toolUse");
    messages.push(reply);
    for (const call of reply.content.filter((b) => b.type === "toolCall")) {
      assert.equal(call.name, name);
      if (trace.length === 4) break;
      const hit = await lookup.spec.execute(call.id, call.arguments, lookup.signal, () => {}, lookup.ctx);
      const text = hit.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .slice(0, 5000);
      trace.push({ args: call.arguments, chars: text.length });
      messages.push({
        role: "toolResult",
        toolName: name,
        toolCallId: call.id,
        isError: !!hit.isError,
        timestamp: Date.now(),
        content: [{ type: "text", text }],
      });
    }
  }
  const evidence = messages.filter((m) => m.role === "toolResult").map((m) => m.content[0].text);
  return complete("<archive_hits>\n" + evidence.join("\n") + "\n</archive_hits>\n" + prompt);
}
