// Offline fixed-schedule comparison of the three session_before_compact implementations.
// The input file is only read. Each run has its own temporary Pi session and HOME.
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { text } from "node:stream/consumers";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const [name, input, baselineDir] = process.argv.slice(2);
const entry = {
  compact: new URL("../../../packages/pi-compact/extensions/index.ts", import.meta.url),
  demand: pathToFileURL(resolve(baselineDir ?? ".", "pi-demand-compact/src/index.ts")),
  blackhole: pathToFileURL(resolve(baselineDir ?? ".", "pi-blackhole/dist/index.js")),
}[name];
if (!entry || !input) throw Error("replay.mjs compact|demand|blackhole session.jsonl [baseline directory]");
const file = resolve(input);
const root = mkdtempSync(join(tmpdir(), "compact-replay-"));
process.env.HOME = process.env.PI_CODING_AGENT_DIR = root;
process.env.PI_BLACKHOLE_MEMORY = "false";
process.chdir(root);
globalThis.fetch = () => { throw Error("offline replay"); };
try {
  const { SessionManager, estimateTokens, DEFAULT_COMPACTION_SETTINGS } = await import("@earendil-works/pi-coding-agent");
  const { prepareCompaction } = await import(new URL("./core/compaction/compaction.js",
    import.meta.resolve("@earendil-works/pi-coding-agent")));
  const raw = input === "-" ? await text(process.stdin) : readFileSync(file, "utf8");
  const source = SessionManager.inMemory(root, undefined, raw.trimEnd().split("\n").map(line => JSON.parse(line)));
  const branch = source.getBranch();
  const sm = SessionManager.create(root, root);
  const handlers = new Map(), tools = new Map();
  const noop = () => {};
  const pi = {
    on(event, cb) { if (!handlers.has(event)) handlers.set(event, []); handlers.get(event).push(cb); return noop; },
    registerTool(tool) { tools.set(tool.name, tool); },
    registerMessageRenderer: noop, registerCommand: noop, registerFlag: noop, getFlag: noop,
    registerShortcut: noop, appendUsage: noop, getSettings: () => ({}),
    events: { on: () => noop, emit: noop },
  };
  let tokens = 0, calls = 0;
  const contextWindow = 272000;
  const signal = new AbortController().signal;
  const ctx = {
    cwd: root, sessionManager: sm, signal, hasUI: false, mode: "print",
    ui: { notify: noop, setStatus: noop, setWidget: noop, setWorkingMessage: noop },
    isIdle: () => true, getContextUsage: () => ({ tokens, contextWindow, percent: 100 * tokens/contextWindow }),
    model: { id: "offline", api: "openai-responses", provider: "offline", contextWindow, maxTokens: 16384 },
    modelRegistry: {
      // One deterministic label for each actual page/tool ID; no simulated semantic quality or model latency.
      streamSimple(_model, { messages }) {
        calls++;
        const prompt = JSON.stringify(messages.at(-1).content).replaceAll("\\n", "\n");
        const ids = Array.from(prompt.matchAll(/^([poi]\d+)  /gm), m => m[1]);
        const text = [...ids.map(id => id + " replay archive evidence"), "progress: offline replay"].join("\n");
        return { result: async () => ({ role:"assistant", stopReason:"stop", content: [{type:"text",text}],
          usage:{input:1,output:1,totalTokens:2,cacheRead:0,cacheWrite:0,cost:{total:0}} }) };
      },
    },
  };
  await (await import(entry.href)).default(pi);
  async function emit(type, data = {}) {
    let result;
    for (const fn of handlers.get(type) ?? []) result = (await fn({type,...data}, ctx)) ?? result;
    return result;
  }
  await emit("session_start", {reason:"startup"});
  const estimate = messages => messages.reduce((n,m) => n + estimateTokens(m), 0);
  function messageText(m) {
    if (m.role === "compactionSummary") return m.summary;
    if (typeof m.content === "string") return m.content;
    return m.content?.filter(b => b.type === "text").map(b => b.text).join("\n") ?? "";
  }
  const rows = [], probes = [];
  let fresh = 0, skipped = 0, probe, latestUser, lastAnswer;
  // Reuse only the selected branch. Do not carry forward another compactor's summaries or usage estimates.
  const edits = new Map(branch.filter(e => e.type === "context_edit").map(e => [e.targetId,e.replacement]));
  const pending = new Set();
  for (const e of branch) {
    if (e.type !== "message" || edits.get(e.id) === null) continue;
    const m = {...e.message, ...edits.get(e.id)};
    if (m.role === "assistant") m.usage = {...m.usage, input:0, output:0, cacheRead:0, cacheWrite:0, totalTokens:0};
    if (m.role === "user") latestUser = messageText(m);
    if (m.role === "assistant" && m.stopReason === "stop" && messageText(m).trim()) lastAnswer = messageText(m);
    if (!probe && m.role === "toolResult" && m.content.some(b => b.type === "text")) {
      // Keep the original 20-character insertion (including newline) for the fixed schedule.
      // Only the lookup key goes to recall; echoing it cannot supply the answer.
      const id = String(rows.length).padStart(4, "0");
      probe = {query: "trace" + id, answer: "proof" + id};
      m.content = [...m.content, {type:"text", text:"\n" + probe.query + " " + probe.answer}];
    }
    sm.appendMessage(m);
    fresh += estimateTokens(m);
    if (m.role === "assistant") {
      pending.clear();
      for (const part of m.content) if (part.type === "toolCall") pending.add(part.id);
    }
    if (m.role === "toolResult") pending.delete(m.toolCallId);
    if (fresh < 131072 || pending.size || !["assistant","toolResult"].includes(m.role)) continue;
    await checkpoint();
  }
  async function checkpoint() {
    tokens = estimate(sm.buildSessionProjection().messages);
    const branchEntries = sm.getBranch();
    const preparation = prepareCompaction(branchEntries, DEFAULT_COMPACTION_SETTINGS);
    if (!preparation) throw Error("No Pi cut");
    preparation.tokensBefore = tokens;
    const start = performance.now();
    const result = await emit("session_before_compact", {branchEntries,preparation,signal,reason:"manual",willRetry:false});
    const ms = performance.now() - start;
    const c = result?.compaction;
    if (c) {
      sm.appendCompaction(c.summary,c.firstKeptEntryId,tokens,c.details,true,c.usage);
      await emit("session_compact", {compactionEntry:sm.getLeafEntry(),fromExtension:true});
    } else skipped++;
    const { messages } = sm.buildSessionProjection();
    // Score the live request or a verbatim copy in the visible summary, never archive text.
    const latestUserVerbatim = c && latestUser?.trim() ? messages.some(m =>
      (m.role === "user" && messageText(m) === latestUser) ||
      (m.role === "compactionSummary" && m.summary.includes(latestUser))) : null;
    // Check both ends; this is a continuity probe, not a semantic grade.
    const answerVisible = !lastAnswer ? null : messages.some(m => {
      if (m.role !== "assistant" && m.role !== "compactionSummary") return false;
      const text = messageText(m);
      return text.includes(lastAnswer.slice(0, 80)) && text.includes(lastAnswer.slice(-80));
    });
    rows.push({fresh, answerVisible, before:tokens, after:estimate(messages), ms:+ms.toFixed(2), chars:c?.summary.length,
      summaryTokens:c ? estimateTokens({role:"compactionSummary", summary:c.summary}) : null, latestUserVerbatim});
    if (probe) probes.push(probe);
    fresh = 0;
    probe = undefined;
  }
  if (!rows.length) throw Error("Not enough history");
  const files = readdirSync(root,{recursive:true}).filter(f => f.endsWith(".md")).map(f => join(root,f));
  // Demand exposes files, not a recall tool. Search by key before checking evidence.
  const archive = name === "demand" ? files.map(f => readFileSync(f,"utf8")) : null;
  const visible = sm.buildSessionProjection().messages.map(messageText);
  let found = 0, cold = 0;
  for (const {query, answer} of probes) {
    if (visible.some(text => text.includes(answer))) continue;
    cold++;
    if (archive) found += Number(archive.some(text => text.includes(query + " " + answer)));
    else {
      const hit = await tools.get(name === "compact" ? "session_recall" : "recall").execute("test",{query},signal,noop,ctx);
      found += Number(hit.content.some(x => x.text?.includes(answer)));
    }
  }
  await emit("session_shutdown", {reason:"quit"});
  console.log(JSON.stringify({name,rounds:rows.length,skipped,calls,found,cold,probes:probes.length,
    retrieval:archive ? "markdown" : "tool",
    latestUserVerbatim:rows.filter(r => r.latestUserVerbatim).length,
    answersVisible:rows.filter(r => r.answerVisible).length,
    answersScored:rows.filter(r => r.answerVisible !== null).length,
    latestUserScored:rows.filter(r => r.latestUserVerbatim !== null).length,
    maxSummaryTokens:Math.max(...rows.map(r => r.summaryTokens ?? 0)),
    archiveBytes:files.reduce((n,f)=>n+statSync(f).size,0),rows}));
} finally {
  rmSync(root, {recursive:true,force:true});
}
