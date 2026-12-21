import { validate } from "./protocol.js";
import { page } from "./page.js";

const stale = "Tab/document changed or unavailable. Run tabs, then see. Verify state before retrying.";
/** @typedef {import("./protocol.js").Command} Command
 * @typedef {{id:number, session:string, url:string, documentId:string, revision:number,
 *   inspecting:number, since?:number, action?:number}} Handle
 * @typedef {{documentId:string, pending:Map<string, number>, droppedThrough:number,
 *   log:Map<string, {seq:number, text:string}>}} Watch
 */

/** @param {string | undefined} url */
const web = url => !!url && /^https?:\/\//i.test(url);
/** @param {string} s @param {number} n */
const short = (s, n) => s.length > n ? s.slice(0, n) + "…" : s;
/** @param {string} s @param {string} [filter] */
const matches = (s, filter) => !filter || s.toLowerCase().includes(filter.toLowerCase());

/** @template K, V @param {Map<K,V>} map @param {number} max */
function trim(map, max) {
  if (map.size > max) {
    for (const [key, value] of map) { map.delete(key); return value; }
  }
}

/** @param {typeof chrome} api @returns {(cmd: Command) => Promise<string>} */
export function createBrowser(api) {
  // No active/current tab and no persistent target IDs across worker restarts.
  /** @type {Map<string, Handle>} */
  const handles = new Map();
  /** @type {Set<number>} */
  const busy = new Set();
  /** @type {Map<number, Watch>} */
  const watches = new Map();
  let sequence = 0;

  /** @param {number} id */
  function invalidate(id) {
    for (const [key, h] of handles) if (h.id === id) handles.delete(key);
    watches.delete(id);
  }
  api.tabs.onRemoved.addListener(invalidate);
  api.tabs.onReplaced.addListener((_, old) => invalidate(old));
  const nav = api.webNavigation;
  /** @param {{frameId:number, tabId:number}} e */
  const onNavigation = e => { if (e.frameId === 0) invalidate(e.tabId); };
  nav.onCommitted.addListener(onNavigation);
  nav.onHistoryStateUpdated.addListener(onNavigation);
  nav.onReferenceFragmentUpdated.addListener(onNavigation);

  // Collect only fetch/XHR metadata for inspected main documents. Never headers,
  // bodies, URL credentials, query strings or requests belonging to another page.
  /** @type {chrome.webRequest.RequestFilter} */
  const filter = { urls: ["http://*/*", "https://*/*"], types: ["xmlhttprequest"] };
  /** @param {chrome.webRequest.OnBeforeRequestDetails | chrome.webRequest.OnCompletedDetails | chrome.webRequest.OnErrorOccurredDetails} e
   * @param {boolean} start */
  function observe(e, start) {
    const watch = watches.get(e.tabId);
    if (!watch || watch.documentId !== e.documentId) return;
    // Keep start order independently of the display window. Redirects reuse
    // request IDs; a completion without a known start may predate observation.
    const { requestId } = e;
    const seq = watch.pending.get(requestId) ?? (start ? ++sequence : undefined);
    if (seq === undefined) return;
    watch.pending.delete(requestId);
    if (start) {
      watch.pending.set(requestId, seq);
      trim(watch.pending, 128);
    }
    const url = new URL(e.url);
    const status = "error" in e ? e.error : "statusCode" in e ? e.statusCode : "pending";
    // Show recent updates, but use the original start for session and action boundaries.
    watch.log.delete(requestId);
    watch.log.set(requestId, { seq, text: `#${requestId} ${e.method} ${status} ${short(url.origin + url.pathname, 180)}` });
    const dropped = trim(watch.log, 40);
    if (dropped) watch.droppedThrough = Math.max(watch.droppedThrough, dropped.seq);
  }
  api.webRequest.onBeforeRequest.addListener(e => { observe(e, true); return undefined; }, filter);
  api.webRequest.onCompleted.addListener(e => observe(e, false), filter);
  api.webRequest.onErrorOccurred.addListener(e => observe(e, false), filter);

  /** @param {number} id */
  async function frame(id) {
    const f = await api.webNavigation.getFrame({ tabId: id, frameId: 0 }).catch(() => null);
    return f?.documentLifecycle === "active" && web(f.url) ? f : null;
  }

  /** @param {string} session @param {number} id @param {{documentId:string, url:string}} target */
  function bind(session, id, { documentId, url }) {
    for (const [key, h] of handles) {
      if (h.session === session && h.id === id && h.documentId === documentId && h.url === url) return key;
    }
    const key = id + "-" + crypto.randomUUID().slice(0, 13);
    handles.set(key, { session, id, documentId, url, revision: 0, inspecting: 0 });
    trim(handles, 2048);
    return key;
  }

  /** @param {Command} cmd */
  async function list({ session, match, offset = 0, limit = 20 }) {
    const all = (await api.tabs.query({})).filter(t => web(t.url) && matches(t.title + " " + t.url, match));
    const items = all.slice(offset, offset + Math.min(limit, 100));
    const lines = await Promise.all(items.map(async t => {
      const f = t.id == null ? null : await frame(t.id);
      const key = f && t.id != null && f.url === t.url && !t.pendingUrl ? bind(session, t.id, f) : "(unavailable)";
      return `${key} w${t.windowId} ${short((t.title ?? "").replace(/\s+/g, " "), 100)} ${short(t.url ?? "", 180)}`;
    }));
    if (offset + items.length < all.length) lines.push(`More: tabs offset=${offset + items.length}`);
    return lines.join("\n") || "No matching web tabs.";
  }

  /** @param {Command} cmd */
  async function open({ session, value = "", active = false }) {
    if (!web(value) || !URL.canParse(value)) throw new Error("open needs an http(s) URL in value.");
    const { id } = await api.tabs.create({ url: value, active });
    if (id == null) throw new Error(stale);
    for (let n = 0; n < 60; n++) {
      const t = await api.tabs.get(id).catch(() => null);
      if (!t) throw new Error(stale);
      if (!t.pendingUrl && t.status === "complete") {
        const f = await frame(id);
        if (f && f.url === t.url) return `${bind(session, id, f)} ${short(f.url, 240)}`;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`Created tab ${id}, page not ready. Check tabs; do not open again.`);
  }

  return async cmd => {
    const kind = validate(cmd);
    const { session, tab = "" } = cmd;
    if (kind === "list") return list(cmd);
    if (kind === "open") return open(cmd);
    const h = handles.get(tab);
    if (!h || h.session !== session) throw new Error(stale);
    const { id, documentId, url } = h;
    const [f, live] = await Promise.all([frame(id), api.tabs.get(id).catch(() => null)]);
    if (!f || f.documentId !== documentId || f.url !== url || h !== handles.get(tab) ||
        live?.url !== url || live.pendingUrl) throw new Error(stale);

    if (kind === "log") {
      const watch = watches.get(id);
      const { since, action } = h;
      if (watch?.documentId !== documentId || since === undefined)
        throw new Error("Use see first to start observing this document.");
      const rows = [...watch.log.values()].filter(r => r.seq > since && matches(r.text, cmd.match));
      const limit = cmd.limit ?? 12;
      const lines = rows.slice(-limit).map(r => action !== undefined && r.seq > action ? "+ " + r.text : r.text);
      if (!lines.length) return watch.droppedThrough > since
        ? "No matching fetch/XHR in retained history (truncated)." : "No matching fetch/XHR observed.";
      if (action !== undefined) lines.unshift("Page traffic (+ started since last action began; cause unknown)");
      if (watch.droppedThrough > since) lines.push("History truncated.");
      if (rows.length > limit) lines.push(`Showing last ${limit} of ${rows.length} retained matches.`);
      return lines.join("\n");
    }

    const write = kind === "write";
    if (write && h.since === undefined) throw new Error("Use see again before acting (new target or another session acted).");
    if (busy.has(id) || (write && h.inspecting > 0))
      throw new Error("Tab busy. Verify state with see before continuing.");
    if (write) {
      busy.add(id);
      h.action = sequence;
      for (const other of handles.values()) {
        if (other === h || other.id !== id) continue;
        other.revision++;
        other.since = other.action = undefined;
      }
    }
    // A read already in flight must not re-enable an invalidated handle.
    const revision = h.revision;
    const start = sequence;
    if (kind === "inspect") {
      if (watches.get(id)?.documentId !== documentId) {
        watches.set(id, { documentId, pending: new Map(), droppedThrough: start, log: new Map() });
        trim(watches, 64);
      }
      h.inspecting++;
    }
    try {
      // Chrome checks documentId on dispatch as well, closing the getFrame/navigation race.
      const [injection] = await api.scripting.executeScript({
        target: { tabId: id, documentIds: [documentId] },
        world: "ISOLATED", func: page, args: [{ ...cmd, session: tab + ":" + revision, expectedUrl: url }],
      }).catch(() => { throw new Error(stale); });
      const result = injection?.result;
      if (injection?.documentId !== documentId || handles.get(tab) !== h || !result) throw new Error(stale);
      if (result.error) throw new Error(result.error);
      if (typeof result.text !== "string") throw new Error(stale);
      if (kind === "inspect") {
        if (revision !== h.revision) throw new Error("Page changed while reading. Use see again.");
        h.since ??= start;
      }
      return result.text;
    } finally {
      if (kind === "inspect") h.inspecting--;
      if (write) busy.delete(id);
    }
  };
}
