import { setImmediate } from "node:timers/promises";

// Blackhole 0.6.0 caches config at session_start. Set PI_BLACKHOLE_MEMORY=true
// and PI_BLACKHOLE_SESSION_FALLBACK=true before startup in the isolated host.
// Force one agent_start at the benchmark cut, not a simulation of live turns.
// The input must trigger OM and fit one chunk (defaults: 15k–40k OM tokens).
export async function observed({ sm, ctx, pi, emit, complete, base }) {
  const registry = ctx.modelRegistry;
  const append = pi.appendEntry;
  const before = sm.getBranch().length;
  const recorded = Promise.withResolvers();
  let timer,
    calls = 0;
  function watchdog(reason) {
    timer = setTimeout(() => recorded.reject(Error(reason)), 5000);
  }

  // agent_start launches consolidation in the background. Wait for the
  // extension's own ledger write, not just the model response.
  pi.appendEntry = (type, data) => {
    const id = append ? append.call(pi, type, data) : sm.appendCustomEntry(type, data);
    if (type === "om.observations.recorded") recorded.resolve();
    if (type === "om.observations.coverage") recorded.reject(Error("Blackhole recorded no observations"));
    return id;
  };
  ctx.modelRegistry = {
    // No model for follow-on reflector/dropper stages in this observer-only run.
    getApiKeyAndHeaders: async () => ({ ok: calls === 0, apiKey: "" }),
    async streamSimple(model, { messages }) {
      clearTimeout(timer);
      try {
        const [system, user] = messages;
        const tool = system.toolsAdded?.find((t) => t.name === "record_observations");
        calls++;
        if (!tool) throw Error("Expected Blackhole's record_observations tool");
        if (calls !== 1) throw Error("Blackhole requested another batch; check schema and sourceEntryIds");
        const prompt = [
          system.content,
          JSON.stringify(tool),
          user.content.map((block) => block.text).join("\n"),
          "Text-only tool bridge: return only the JSON arguments for one record_observations call covering the entire chunk, with complete=true. No markdown or wrapper.",
        ].join("\n\n");
        const raw = await complete(prompt);
        const args = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""));
        if (args.complete !== true) throw Error("Blackhole observer did not close the batch");
        watchdog("Blackhole did not persist observer output");
        return toolResponse(model, tool.name, args);
      } catch (error) {
        recorded.reject(error);
        throw error;
      }
    },
  };
  try {
    watchdog("Blackhole observer not launched; check session fallback and OM threshold");
    await Promise.all([emit("agent_start", {}), recorded.promise]);
    await setImmediate(); // let the pipeline advance its cursor and finish
    const entries = sm
      .getBranch()
      .slice(before)
      .filter((e) => e.type === "custom" && e.customType === "om.observations.recorded");
    const data = entries[0]?.data;
    if (
      entries.length !== 1 ||
      calls !== 1 ||
      !data?.observations?.length ||
      !data.observations.every((o) => o.content.trim() && o.sourceEntryIds?.length)
    ) {
      throw Error("Expected one new nonempty Blackhole observation batch");
    }
    return { calls, observations: data.observations.length, coversUpToId: data.coversUpToId };
  } finally {
    clearTimeout(timer);
    ctx.modelRegistry = registry;
    if (append) pi.appendEntry = append;
    else delete pi.appendEntry;
  }
}

function toolResponse(model, name, args) {
  // Pi executes the real tool, including schema and citation validation.
  // complete() does not report token usage; zeros are not cost estimates.
  const message = {
    role: "assistant",
    api: model.api,
    provider: model.provider,
    model: model.id,
    stopReason: "toolUse",
    timestamp: Date.now(),
    content: [{ type: "toolCall", id: "observer-1", name, arguments: args }],
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
  return {
    async *[Symbol.asyncIterator]() {
      yield { type: "done", reason: "toolUse", message };
    },
    result: async () => message,
  };
}
