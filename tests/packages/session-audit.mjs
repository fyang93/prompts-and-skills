// Opt-in offline audit. Never execute recorded calls, start a live agent or
// print session values. Keep at most one transcript in memory at a time.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { stripVTControlCharacters as plain } from "node:util";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { Check } from "typebox/value";
import browse from "../../packages/pi-browse/src/index.ts";
import { operations, validate } from "../../packages/pi-browse/chrome/protocol.js";
import { serviceTier } from "../../packages/pi-codex/src/speed.ts";
import { checkpoint, MAX_CHARS } from "../../packages/pi-compact/extensions/checkpoint.ts";
import { registerRecall } from "../../packages/pi-compact/extensions/recall.ts";
import footer from "../../packages/pi-footer/extensions/index.ts";
import goal, { reportKind } from "../../packages/pi-goal/extensions/index.ts";
import { incoming } from "../../packages/pi-peer/extensions/copy.ts";
import web from "../../packages/pi-search/index.ts";
import { anonymousSources, search } from "../../packages/pi-search/src/search.mjs";

const [root, before, split] = process.argv.slice(2);
if (!root || !(Date.parse(split) < Date.parse(before)))
  throw Error("session-audit.mjs SESSION_ROOT BEFORE_ISO SPLIT_ISO");

const noop = () => {};
const tools = new Map();
for (const register of [browse, web, registerRecall])
  register({ on: noop, registerCommand: noop, registerTool: t => tools.set(t.name, t) });

const add = (r, k, n = 1) => { r[k] = (r[k] ?? 0) + n; };
const compact = text => plain(text).replace(/\s+/gu, "");
const latestEdits = branch => new Map(branch.filter(e => e.type === "context_edit").map(e => [e.targetId, e.replacement]));

function reflow(sessionManager, model, thinkingLevel) {
  let component;
  const theme = { fg: (_, s) => s };
  const data = {
    getAvailableProviderCount: () => 2, getGitBranch: () => undefined,
    getExtensionStatuses: () => new Map(), onBranchChange: () => noop,
  };
  const ctx = {
    mode: "tui", sessionManager, model, thinkingLevel, getContextUsage: noop,
    modelRegistry: { isUsingOAuth: () => false },
    ui: { theme, setFooter: create => { component = create({}, theme, data); } },
  };
  footer({ on: (_, start) => start({}, ctx), getSettings: () => ({}) });
  const wide = compact(component.render(512).join(""));
  return wide.includes(compact(model.id)) && !wide.includes("NaN") &&
    [20, 44, 80, 132, 512].every(width => {
      const rows = component.render(width);
      return rows.every(row => visibleWidth(row) <= width) && compact(rows.join("")) === wide;
    });
}

async function nested(call, row) {
  const { name, arguments: args, status } = call;
  if (!["browse", "search", "read_page"].includes(name)) return;
  add(row, name);
  if (status === "error") add(row, name + "Errors");
  if (!Check(tools.get(name).parameters, args)) return add(row, name + "Invalid");
  if (name === "browse") {
    if (Object.hasOwn(operations, args.op)) {
      add(row, "chromeCommands");
      try { validate({ ...args, session: "offline" }); }
      catch { add(row, "protocolRejected"); }
    }
    if (["eval", "see", "tabs", "read", "click", "fill", "batch"].includes(args.op))
      add(row, "browse_" + args.op);
  } else if (name === "read_page") {
    if (/\.pdf(?:$|[?#])/i.test(args.url)) {
      add(row, "pdfPath");
      if (status === "error") add(row, "pdfErrors");
    }
    if (Array.isArray(args.match) && args.match.length > 1) add(row, "multiMatch");
  } else {
    const queries = new Set([args.query].flat().map(q => q.trim()).filter(Boolean));
    if (queries.size > 1) add(row, "multiQuery");
    if (args.sources > 1) add(row, "multiSource");
    // Real query inputs, deterministic offline provider. A broken first
    // source must not prevent another enabled source returning a citation.
    const config = { search: anonymousSources.slice(0, 2), width: "auto" };
    const returned = new Set();
    const output = await search(args, config, {}, undefined, async (id, q) => {
      if (id === config.search[0]) throw Error("unavailable");
      returned.add(q);
      return [{ url: "https://example.org/" + returned.size, title: "ok" }];
    });
    if (returned.size !== queries.size || ![...queries].every(q => returned.has(q)) ||
        (output.match(/https:\/\/example\.org\/\d+/g) ?? []).length !== queries.size)
      add(row, "fallbackFailures");
  }
}

const body = content => typeof content === "string" ? content :
  (content ?? []).filter(c => c.type === "text").map(c => c.text).join("\n");

function checkpoints(branch, row) {
  // Rebuild each archived prefix with the current renderer at the recorded
  // boundary. This isolates selection from host timing / trigger policy.
  let last = 0;
  for (const [i, cut] of branch.entries()) {
    if (cut.type !== "compaction") continue;
    add(row, "cuts");
    const end = cut.firstKeptEntryId == null ? i : branch.findIndex(e => e.id === cut.firstKeptEntryId);
    if (end < 0 || end > i) { add(row, "invalidCut"); continue; }
    last = end;
    const prefix = branch.slice(0, i);
    const summary = checkpoint(prefix, end, MAX_CHARS);
    if (!summary || summary.length > MAX_CHARS) add(row, "badCheckpoint");
    const current = latestEdits(prefix);
    const user = prefix.slice(0, end).findLast(e => e.message?.role === "user" && current.get(e.id) !== null);
    if (!user) continue;
    const content = current.get(user.id)?.content ?? user.message.content;
    const text = body(content);
    if (!text.trim()) continue;
    add(row, "archived");
    if (Array.isArray(content) && content.some(c => c.type === "image")) add(row, "withImage");
    if (summary?.includes(text)) {
      add(row, "verbatim");
      // Negative control: can another source (e.g. a tool echo or
      // repeated request) get the same credit without this user entry?
      const hidden = { type: "context_edit", targetId: user.id, replacement: null };
      if (checkpoint([...prefix, hidden], end, MAX_CHARS)?.includes(text)) add(row, "alsoWithoutSource");
    } else if (text.length > MAX_CHARS) add(row, "oversizeMiss");
    else if (text.split(/\r?\n/u).every(line => summary?.includes(line))) add(row, "linesPresent");
    else add(row, "otherMiss");
  }
  return last;
}

async function recallProbes(sessionManager, branch, edits, last, row) {
  const recall = async params => (await tools.get("session_recall").execute("audit", params,
    undefined, undefined, { sessionManager })).content[0];
  if ([...edits.values()].includes(null)) {
    const absent = await recall({ id: "absent-in-audit" });
    for (const [id, replacement] of edits) if (replacement === null) {
      add(row, "hidden");
      const reply = await recall({ id });
      if (reply.type !== absent.type || reply.text !== absent.text) add(row, "exposed");
    }
  }
  // Independently identify one contiguous, unedited, single-call batch per
  // compacted session. Require both IDs and actual evidence, not an echoed key.
  for (let i = 1; i < last; i++) {
    const { id, message: result } = branch[i];
    const owner = branch[i - 1];
    if (result?.role !== "toolResult" || owner.message?.role !== "assistant" ||
        edits.has(id) || edits.has(owner.id) || ["error", "aborted"].includes(owner.message.stopReason) ||
        result.toolName === "session_recall" || result.nestedCalls?.calls.some(c => c.name === "session_recall") ||
        (edits.size && result.nestedCalls && !result.nestedCalls.complete)) continue;
    const calls = owner.message.content.filter(c => c.type === "toolCall");
    if (calls.length !== 1 || calls[0].id !== result.toolCallId || calls[0].name !== result.toolName) continue;
    const line = body(result.content).slice(0, 3500).split(/\r?\n/).find(s => s.trim().length >= 64);
    if (!line) continue;
    const evidence = line.trim().slice(0, 64);
    add(row, "receipts");
    if ((await recall({ id })).text.includes(evidence)) add(row, "readById");
    const trace = (await recall({ id, trace: true })).text;
    if (trace.includes(owner.id) && trace.includes(id)) add(row, "paired");
    const query = evidence.slice(0, 32);
    let before, located = false;
    for (let page = 1; page <= 10; page++) {
      const match = (await recall({ query, before })).text;
      // The evidence must occur in the target hit, not an adjacent one.
      const hit = match.split(/\n\n/u).find(record => record.includes(id));
      if (hit) {
        located = true;
        add(row, !hit.includes(evidence) ? "snippetOnly" : page === 1 ? "byPrefix" : "laterPage");
        break;
      }
      before = /before=(\S+)$/.exec(match)?.[1];
      if (!before || !branch.some(e => e.id === before)) break;
    }
    if (!located) add(row, before ? "beyondBudget" : "notLocated");
    break;
  }
}

// First observable signal per start, not a verified outcome or an SDK
// settlement event. A provider error can be retried in the same activity.
function goalSignals(branch, start, edits, row) {
  let signal;
  for (let i = start + 1; i < branch.length; i++) {
    const e = branch[i];
    if (e.customType === "goal") break;
    if (e.customType === "pi-wake") {
      if (signal === "goalStopped") add(row, "wakeAfterGoalStop");
      break;
    }
    // A proposed terminal report followed by a checkpoint was not final.
    if (e.customType === "goal.checkpoint") {
      add(row, "goalCheckpoints");
      signal = undefined;
      continue;
    }
    if (signal === "goalStopped" || signal === "goalMet") {
      if (e.message?.role === "user" || e.message?.role === "assistant") break;
      continue;
    }
    if (signal && e.message?.role === "user") break;
    const m = e.message;
    if (m?.role !== "assistant") continue;
    // Pi can hide a failed attempt before retrying. Never inspect its content.
    if (edits.has(e.id)) { signal = "goalUnresolved"; continue; }
    if (m.stopReason === "aborted") { signal = "goalAborted"; break; }
    signal = m.stopReason === "error" ? "goalError" : undefined;
    if (m.stopReason !== "stop") continue;
    const kind = reportKind(body(m.content));
    signal = kind === "met" ? "goalMet" : kind === "stopped" ? "goalStopped" : "goalUnresolved";
  }
  add(row, signal ?? "goalUnresolved");
}

// Counterfactual cold resume: retain the active branch up to the next goal
// switch, but none of its conversation in the visible suffix. No real turn.
async function resume(branch, start, row) {
  const later = branch.slice(start + 1);
  const stop = later.findIndex(e => e.type === "custom" && e.customType === "goal");
  const prefix = branch.slice(0, start + 1 + (stop < 0 ? later.length : stop));
  const edits = latestEdits(prefix);
  const inputs = prefix.slice(start).filter((e, i) => (!i || e.message?.role === "user") && edits.get(e.id) !== null);
  const expected = inputs.map(e => body(edits.get(e.id)?.content ?? e.message?.content ?? e.content));
  const boundary = { type: "compaction", id: "audit-cut", firstKeptEntryId: "audit-cut" };
  const handlers = new Map();
  const ctx = {
    model: { contextWindow: 128000 }, mode: "print", ui: { setStatus: noop, notify: noop },
    sessionManager: { getBranch: () => [...prefix, boundary] },
    abort: noop, waitForIdle: noop, isIdle: () => true, hasPendingMessages: () => false,
  };
  let request;
  goal({
    on: (key, fn) => handlers.set(key, fn),
    registerCommand: (_, command) => handlers.set("command", command.handler),
    sendMessage() {
      request = handlers.get("context")({ messages: [] }, ctx)?.messages.map(m => body(m.content)).join("\n");
    },
  });
  await handlers.get("command")("resume", ctx);
  if (expected.length > 1) add(row, "withUpdates");
  if (!request) return add(row, "blocked");
  let at = 0;
  for (const text of expected) {
    const quoted = JSON.stringify(text).slice(1, -1);
    const found = request.indexOf(quoted, at);
    if (found < 0) return add(row, "incomplete");
    at = found + quoted.length;
  }
  add(row, "resumed");
}

function renderPeer(entry, row) {
  const theme = { fg: (_, s) => s, bold: s => s };
  const view = incoming(entry, { expanded: true, outputPad: 0 }, theme);
  if (compact(view.render(132).join("")) === compact(body(entry.content))) add(row, "peerIntact");
}

async function inspect(entries) {
  const [header] = entries;
  const sm = SessionManager.inMemory(header.cwd, undefined, entries);
  const branch = sm.getBranch();
  const edits = latestEdits(branch);
  const input = branch.find(e => (e.message?.role === "user" ||
    (e.type === "custom_message" && ["goal", "peer", "lark"].includes(e.customType))) && edits.get(e.id) !== null);
  const first = input && body(edits.get(input.id)?.content ?? input.message?.content ?? input.content);
  if (!first?.trim()) return;
  const row = {};
  const receipts = new Set();
  let model, thinkingLevel;
  for (const [index, e] of branch.entries()) {
    const m = e.message;
    if (m?.role === "assistant") {
      add(row, "responses");
      model = { id: m.model, provider: m.provider, api: m.api, reasoning: true };
      thinkingLevel = m.thinkingLevel;
      const openai = (m.provider === "openai" && m.api === "openai-responses") ||
        (m.provider === "openai-codex" && m.api === "openai-codex-responses");
      if (openai) add(row, "responsesAPI");
      if (serviceTier("Standard", model)) add(row, "unexpectedTier");
      for (const speed of ["Fast", "Ultrafast"]) if (serviceTier(speed, model))
        add(row, openai ? speed : "unexpectedTier");
    }
    if (m?.role === "toolResult" && !edits.has(e.id)) {
      if (m.nestedCalls && !m.nestedCalls.complete) add(row, "partialLogs");
      for (const call of m.nestedCalls?.calls ?? []) await nested(call, row);
    }
    if (e.type !== "custom_message" || edits.get(e.id) === null) continue;
    if (e.customType === "goal" && e.details === "start") {
      add(row, "goals");
      goalSignals(branch, index, edits, row);
      await resume(branch, index, row);
    }
    if (e.customType === "peer") {
      add(row, "incoming");
      renderPeer(e, row);
    }
    if (e.customType === "pi-wake") {
      add(row, "wake");
      if (!Array.isArray(e.details?.keys)) { add(row, "unkeyed"); continue; }
      if (e.details.session !== header.id) add(row, "foreignReceipt");
      for (const key of e.details.keys) {
        add(row, "wakeKeys");
        if (receipts.has(key)) add(row, "repeatedKey");
        receipts.add(key);
      }
    }
  }
  if (!model) return;
  if (!reflow(sm, model, thinkingLevel)) add(row, "reflowFailures");
  const last = checkpoints(branch, row);
  await recallProbes(sm, branch, edits, last, row);
  const signature = createHash("sha256").update(first.normalize("NFKC").trim().replace(/\s+/gu, " ")).digest("hex");
  return { cwd: header.cwd, time: Date.parse(header.timestamp), signature, row };
}

const sum = values => values.reduce((a, b) => a + b, 0);
const round = n => Math.round(10000 * n) / 10000;
function report(sessions) {
  const rows = sessions.map(s => s.row);
  const totals = {};
  for (const row of rows) for (const [key, n] of Object.entries(row)) add(totals, key, n);
  const projects = Map.groupBy(sessions, s => s.cwd);
  const counts = [...projects.values()].map(group => group.length);
  const stats = {};
  for (const [key, outcome] of Object.entries({
    responses: "responsesAPI", browse: "browseErrors", search: "searchErrors", read_page: "read_pageErrors",
    goals: "resumed", incoming: "peerIntact", wake: null, cuts: null, archived: "verbatim", receipts: "byPrefix",
  })) {
    const active = sessions.filter(s => s.row[key]);
    if (!active.length) continue;
    const sizes = active.map(s => s.row[key]).sort((a, b) => a - b);
    const quantile = q => sizes[Math.ceil(sizes.length * q) - 1];
    const groups = Map.groupBy(active, s => s.cwd);
    stats[key] = { sessions: active.length, dirs: groups.size,
      p50: quantile(.5), p95: quantile(.95), max: sizes.at(-1), topShare: round(sizes.at(-1) / totals[key]) };
    if (!outcome) continue;
    stats[key].outcome = outcome;
    const mean = group => sum(group.map(s => (s.row[outcome] ?? 0) / s.row[key])) / group.length;
    Object.assign(stats[key], {
      withOutcome: active.filter(s => s.row[outcome]).length,
      allOutcome: active.filter(s => s.row[outcome] === s.row[key]).length,
      pooled: round((totals[outcome] ?? 0) / totals[key]), sessionMean: round(mean(active)),
      dirMean: round(sum([...groups.values()].map(mean)) / groups.size),
    });
  }
  return { sessions: rows.length, dirs: projects.size, topDir: Math.max(0, ...counts), totals, stats };
}

const seen = new Set(), all = [], excluded = {};
for (const dir of readdirSync(root, { withFileTypes: true })) {
  if (!dir.isDirectory()) continue;
  const path = join(root, dir.name);
  for (const file of readdirSync(path, { withFileTypes: true })) {
    if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
    const src = join(path, file.name);
    try {
      if (statSync(src).mtimeMs >= Date.parse(before)) { add(excluded, "recent"); continue; }
      const data = readFileSync(src, "utf8");
      const header = JSON.parse(data.split("\n", 1)[0]);
      if (header.type !== "session" || header.version !== 3 || header.parentSession ||
          !header.cwd.startsWith(homedir() + sep)) { add(excluded, "outside"); continue; }
      if (!header.id || !Number.isFinite(Date.parse(header.timestamp))) throw Error();
      if (seen.has(header.id)) { add(excluded, "duplicate"); continue; }
      seen.add(header.id);
      const entries = data.trimEnd().split("\n").map(JSON.parse);
      // A cycle could make the SDK's in-memory branch traversal unbounded.
      const ids = new Set();
      for (const e of entries.slice(1)) {
        if (!e.id || ids.has(e.id) || (e.parentId && !ids.has(e.parentId))) throw Error();
        ids.add(e.id);
      }
      const sample = await inspect(entries);
      if (sample) all.push(sample);
      else add(excluded, "noTextOrAssistant");
    } catch {
      // Exceptions may include credentials, file paths or the entire JSON line.
      add(excluded, "failed");
    }
  }
}
all.sort((a, b) => a.time - b.time);
const unique = [...Map.groupBy(all, s => s.signature).values()].map(group => group[0]);
const [largest] = [...Map.groupBy(all, s => s.cwd)].sort((a, b) => b[1].length - a[1].length)[0] ?? [];
const early = unique.filter(s => s.time < Date.parse(split));
const late = unique.filter(s => s.time >= Date.parse(split));
const priorDirs = new Set(all.filter(s => s.time < Date.parse(split)).map(s => s.cwd));
const groups = { all, unique, withoutLargest: all.filter(s => s.cwd !== largest),
  early, late, newDirs: late.filter(s => !priorDirs.has(s.cwd)) };
const results = Object.fromEntries(Object.entries(groups).map(([key, group]) => [key, report(group)]));
console.log(JSON.stringify({ excluded, ...results }));
const failures = ["badCheckpoint", "invalidCut", "exposed", "unexpectedTier", "incomplete",
  "fallbackFailures", "reflowFailures", "foreignReceipt", "repeatedKey"];
if (!all.length || excluded.failed || failures.some(key => results.all.totals[key])) process.exitCode = 1;
