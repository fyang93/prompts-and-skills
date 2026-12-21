// Serialized by executeScript into the document's ISOLATED world. Light DOM only;
// visibility isn't hit testing, and DOM events aren't trusted keyboard/mouse input.
// see pages the current snapshot (UTF-16 offsets); wait polls visible text, not field values.
// fill supports text-like fields, single selects and plain text in empty editing hosts.
// press sends keydown/up with KeyboardEvent.key, not native defaults such as submit.
// Unchanged nodes can still acquire new JS handlers. Always verify application effects.
/** @param {import("./protocol.js").Command & {expectedUrl?:string}} cmd */
export async function page(cmd) {
  // Native controls share a small optional surface; narrow to a concrete
  // element before mutation. Types disappear when Chrome serializes page().
  /** @typedef {HTMLElement & Partial<Pick<HTMLInputElement, "value"|"name"|"type"|"form"|"labels"|"alt"|"placeholder"|"checked"|"indeterminate"|"readOnly"|"required"|"validity"|"validationMessage"|"autocomplete">> & {href?:string}} Control
   * @typedef {{key:string, owner:HTMLFormElement|null, draft:string|boolean|undefined, ref:string, published:boolean, partial?:{line:string, end:number}, fields:Control[]}} Entry
   * @typedef {{next:number, views:Map<string, WeakMap<Element, Entry>>}} State */
  try {
    const { op, ref, session, value, match = "", offset = 0, limit = 4000 } = cmd;
    const samePage = () => cmd.expectedUrl === undefined || location.href === cmd.expectedUrl;
    if (!samePage()) return { error: "Page URL changed; refresh tabs and see." };
    const controls = 'a[href],button,input,textarea,select,summary,[onclick],[tabindex]:not([tabindex="-1"]),' +
      '[contenteditable]:not([contenteditable=false]),[role=button],[role=link],[role=tab],[role=checkbox],' +
      '[role=radio],[role=switch],[role=menuitem],[role=option],[role=combobox],[role=textbox]';
    /** @param {string|null|undefined} s */
    const clean = s => (s || "").replace(/\s+/g, " ").trim();
    const needle = clean(match).toLowerCase();
    /** @param {string} s */
    const matches = s => s.toLowerCase().includes(needle);
    /** @param {number} ms */
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

    // Never write refs into page markup. A replacement (even a clone) has no
    // entry. IDs are unique across sessions and never recycled in this document.
    const doc = /** @type {Document & {[k:symbol]:State}} */ (document);
    /** @type {State} */
    const state = doc[Symbol.for("pi-browse")] ??= { next: 1, views: new Map() };
    // The worker changes the view key after another session acts. Re-reading
    // even one unrelated line must not revive references from the old view.
    /** @type {WeakMap<Element, Entry>} */
    const nodes = state.views.get(session) ?? new WeakMap();
    state.views.set(session, nodes);
    const oldest = state.views.keys().next().value;
    if (oldest !== undefined && state.views.size > 64) state.views.delete(oldest);
    /** @param {Control} el */
    function name(el) {
      const ids = el.getAttribute("aria-labelledby")?.split(/\s+/) || [];
      const button = el instanceof HTMLInputElement && /^(submit|button|reset)$/.test(el.type);
      const text = el.matches("input,textarea,select") || el.isContentEditable || el.querySelector(controls)
        ? "" : clean(el.innerText);
      const label = clean(ids.map(id => document.getElementById(id)?.textContent).join(" ")) ||
        clean(el.getAttribute("aria-label")) ||
        clean(Array.from(el.labels || [], l => l.innerText.replace(el.innerText, "")).join(" "));
      if (label && text && label !== text) return label + " " + text;
      return label || text || clean(button ? el.value : el.alt || el.placeholder || el.title || el.name || el.id);
    }
    // A native control's null form (e.g. unmatched form=) is authoritative.
    // Only controls without a form property use their surrounding form.
    /** @param {Control} el */
    const owner = el => el.form === undefined ? el.closest("form") : el.form;
    /** @param {Control} el */
    function identity(el, label = name(el)) {
      const row = el.closest("tr,li,[role=row]");
      // fill accepts labels and values. Bind both, including unselected options;
      // selecting an existing option changes only the draft, not this mapping.
      const options = el instanceof HTMLSelectElement
        ? Array.from(el.options, o => [o.value, o.label, o.matches(":disabled")]) : null;
      return JSON.stringify([el.localName, el.type, el.id, el.name, el.href, el.getAttribute("role"),
        label, options, owner(el)?.action, el.getAttribute("formaction"), row instanceof HTMLElement ? row.innerText : null,
        el.checked, el.indeterminate, el.getAttribute("aria-checked"), el.getAttribute("aria-pressed")]);
    }
    /** @param {Control} el @param {Entry|undefined} entry */
    function sameControl(el, entry, key = identity(el)) {
      return entry?.key === key && entry.owner === owner(el);
    }
    // Don't cache passwords. For those fields only an empty/nonempty change is detectable.
    /** @param {Control} el */
    const password = el => el.type === "password" || /^(new|current)-password$/.test(el.autocomplete ?? "");
    /** @param {HTMLElement} el */
    const editingHost = el => el.isContentEditable && !el.parentElement?.isContentEditable;
    /** @param {Control} el */
    function draft(el) {
      if (el instanceof HTMLSelectElement) return JSON.stringify(Array.from(el.selectedOptions, o => o.index));
      if (password(el)) return Boolean(el.value);
      return editingHost(el) ? el.innerHTML : el.value;
    }
    /** @param {Control} el @param {string} label */
    function reference(el, label) {
      const key = identity(el, label);
      const old = nodes.get(el);
      const value = draft(el);
      if (old && sameControl(el, old, key) && old.draft === value) return old.ref;
      const id = "r" + state.next++;
      nodes.set(el, { key, owner: owner(el), draft: value, ref: id, published: false, fields: [] });
      return id;
    }
    /** @param {Element} el */
    const disabled = el => el.matches(":disabled") || el.closest('[inert],[aria-disabled=true]');
    /** @param {Control} el */
    const readonly = el => el.readOnly || el.getAttribute("aria-readonly") === "true";
    /** @param {Element} el */
    const visible = el => el.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true });
    /** @type {Map<HTMLFormElement, Control[]>} */
    const formFields = new Map();
    // Native form ownership includes controls outside the form with form=.
    // Compare live controls, not FormData (which can trigger page listeners).
    /** @param {Control} el */
    function fields(el) {
      const form = owner(el);
      if (!form) return [];
      const known = formFields.get(form);
      if (known) return known;
      const live = Array.from(form.elements).filter(node => node instanceof HTMLElement)
        .filter(node => node.matches("input,textarea,select") && visible(node) && !disabled(node));
      // Editing hosts aren't in form.elements, but submit handlers can read them.
      for (const node of form.querySelectorAll("[contenteditable]")) {
        if (node instanceof HTMLElement && editingHost(node) && visible(node) && !disabled(node)) live.push(node);
      }
      formFields.set(form, live);
      return live;
    }
    /** @param {Control} el */
    function observed(el) {
      const entry = nodes.get(el);
      return entry?.published && sameControl(el, entry) && entry.draft === draft(el);
    }
    /** @param {Control} el */
    function formCurrent(el) {
      const previous = nodes.get(el)?.fields;
      if (!previous) return false;
      formFields.clear(); // focus handlers may have changed the form
      const live = fields(el);
      return previous.length === live.length &&
        live.every((field, i) => previous[i] === field && observed(field));
    }
    // Chrome inserts a paragraph per line in editors like Quill. innerText
    // adds paragraph spacing, and an empty paragraph uses a placeholder <br>.
    /** @param {HTMLElement} el */
    function editorText(el) {
      const lines = [];
      for (const node of el.childNodes) {
        if (!lines.length && node instanceof Text) lines.push(node.data);
        else if (node instanceof HTMLElement && node.matches("p,div") && visible(node))
          lines.push(node.innerHTML === "<br>" ? "" : node.innerText);
        else return el.innerText;
      }
      return lines.join("\n");
    }
    /** @param {Control} el @param {string} label */
    function describe(el, label) {
      const input = el instanceof HTMLInputElement;
      const kind = el.getAttribute("role") || (input ? el.type : el.localName === "a" ? "link" : el.localName);
      const parts = [`[${reference(el, label)}]`, kind, label];
      if (el.matches("input:is([type=checkbox],[type=radio])")) {
        parts.push(el.indeterminate ? "mixed" : el.checked ? "checked" : "unchecked");
      } else if (el instanceof HTMLSelectElement) {
        parts.push(JSON.stringify(Array.from(el.selectedOptions, o => o.label).join(", ")));
        parts.push("options:" + Array.from(el.options, o => o.label).join("|"));
      } else if (password(el)) {
        parts.push(el.value ? "••••" : "empty");
      } else if (el.localName === "textarea" || (input && !/^(submit|button|reset|image|file)$/.test(el.type))) {
        parts.push(JSON.stringify(el.value));
      } else if (el.isContentEditable) {
        parts.push(JSON.stringify(editorText(el)));
      }
      if (disabled(el)) parts.push("disabled");
      if (readonly(el)) parts.push("readonly");
      if (el.required) parts.push("required");
      for (const attr of ["checked", "selected", "pressed", "expanded", "invalid"]) {
        if (el.hasAttribute("aria-" + attr)) parts.push(attr + "=" + el.getAttribute("aria-" + attr));
      }
      if (el.matches(":user-invalid") || el.validity?.customError)
        parts.push(password(el) ? "invalid" : clean(el.validationMessage));
      return parts.filter(Boolean).join(" ");
    }

    function snapshot() {
      const reading = op === "see";
      /** @type {string[]} */
      const lines = [], feedback = [];
      /** @type {Map<number, Control>} */
      const candidates = new Map();
      let line = "";
      function flush() {
        const s = clean(line);
        if (s && matches(s)) lines.push(s);
        line = "";
      }
      /** @param {Control} el */
      function walk(el) {
        if (el.matches("script,style,noscript,template") || (!reading && el.matches("input,textarea,select"))) return;
        const display = getComputedStyle(el).display;
        if (display !== "contents" && !visible(el)) return;
        // Surface explicit feedback even when it follows thousands of list rows.
        if (reading && el.matches("output,[role=alert],[role=status]") && !el.querySelector(controls)) {
          const message = clean(el.innerText);
          if (message && matches(message)) feedback.push(message);
          return;
        }
        const control = reading && el.matches(controls);
        const block = control || el.localName === "br" || !display.startsWith("inline") && display !== "contents";
        if (control) {
          const label = name(el);
          if (clean(line) === label && el.labels?.length) line = "";
          flush();
          const description = describe(el, label);
          if (matches(description)) {
            candidates.set(lines.length, el);
            lines.push(description);
          }
          if (el.matches("input,textarea,select") || !el.querySelector(controls)) return;
        } else if (block) flush();
        if (reading && el.matches("h1,h2,h3,h4,h5,h6,[role=heading]")) line += "# ";
        const closed = el instanceof HTMLDetailsElement && !el.open;
        for (const node of el.childNodes) {
          if (closed && !(node instanceof HTMLElement && node.localName === "summary")) continue;
          if (node instanceof Text) line += node.data;
          else if (node instanceof HTMLElement) walk(node);
        }
        if (block) flush();
      }
      const title = clean(document.title);
      if (reading && title && matches(title)) feedback.push(title);
      if (document.body) walk(document.body);
      flush();
      // Accumulate only a contiguous prefix of the same control line. A gap,
      // changed description or new draft cannot authorize an unseen suffix.
      let pos = feedback.reduce((sum, s) => sum + s.length + 1, 0);
      for (const [index, line] of lines.entries()) {
        if (pos >= offset + limit) break;
        const el = candidates.get(index);
        if (el && pos + line.length > offset) {
          const entry = nodes.get(el);
          if (!entry) throw Error("Control disappeared");
          const prefix = entry.partial?.line === line ? entry.partial.end : 0;
          const end = offset + limit - pos;
          if (offset <= pos + prefix && end > prefix) {
            if (end >= line.length) {
              entry.published = true;
              entry.fields = fields(el);
              entry.partial = undefined;
            } else entry.partial = { line, end };
          }
        }
        pos += line.length + 1;
      }
      return feedback.concat(lines).join("\n");
    }
    if (op === "see") {
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 20000)
        return { error: "Use offset >= 0 and limit 1..20000." };
      const all = snapshot();
      const end = offset + limit;
      const more = end < all.length ? `\n… more: see offset=${end}${needle ? " (same match)" : ""}` : "";
      return { text: all.slice(offset, end) + more || (all ? "(end)" : needle ? "(no match)" : "(empty)") };
    }
    if (op === "wait") {
      if (!needle) return { error: "wait requires match." };
      const until = Date.now() + 5000;
      do {
        if (!samePage()) return { error: "Page changed during wait." };
        if (snapshot()) return { text: "Text found." };
        await sleep(250);
      } while (Date.now() < until);
      return { error: "Timed out waiting for text." };
    }

    const el = Array.from(document.querySelectorAll(controls)).find(node => ref && nodes.get(node)?.ref === ref);
    if (!(el instanceof HTMLElement)) return { error: "Unknown ref; use see." };
    const entry = nodes.get(el);
    const current = () => el?.isConnected && el.ownerDocument === document && samePage() && visible(el) &&
      sameControl(el, entry);
    if (!entry?.published || !current() || entry.draft !== draft(el)) return { error: "Unknown, hidden or stale ref; use see." };
    if (disabled(el)) return { error: "Control disabled." };
    const changed = { error: "Form changed or fields not observed. Read the form with see before acting." };
    if (op === "click") {
      if (!formCurrent(el)) return changed;
      /** @type {{event?:MouseEvent}} */
      const captureResult = {};
      /** @param {MouseEvent} e */
      const capture = e => { captureResult.event = e; };
      el.addEventListener("click", capture, true);
      try { el.click(); } finally { el.removeEventListener("click", capture, true); }
      const { event } = captureResult;
      if (!event) return { error: "Click not observed; check with see before retrying." };
      return { text: `Click dispatched${event.defaultPrevented ? " (default prevented)" : ""}; verify with see.` };
    }

    if (typeof value !== "string") return { error: "Missing value." };
    if (op === "fill" && readonly(el)) return { error: "Control readonly." };
    const fillable = el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement ||
      (el instanceof HTMLInputElement && /^(text|search|url|email|tel|password|number|date|time|datetime-local|month|week)$/.test(el.type));
    const editor = editingHost(el);
    if (op !== "press" && (op !== "fill" || !(fillable || editor)))
      return { error: "Fill needs a text field, single select or empty editor." };
    if (op === "press" && !formCurrent(el)) return changed;
    el.focus();
    if (!current() || disabled(el) || document.activeElement !== el) return { error: "Focus failed or target changed; use see." };
    if (op === "press") {
      if (!observed(el) || !formCurrent(el)) return changed;
      /** @param {string} type */
      const key = type => el.dispatchEvent(new KeyboardEvent(type, { key: value, bubbles: true, cancelable: true, composed: true }));
      const accepted = key("keydown");
      if (!current() || document.activeElement !== el) return { error: "Target changed after keydown; verify with see." };
      key("keyup");
      return { text: `Synthetic key events dispatched${accepted ? "" : " (keydown canceled)"}; no native typing/submit. Verify with see.` };
    }

    if (readonly(el) || entry.draft !== draft(el)) return { error: "Field changed; use see before filling." };
    if (editor) {
      // Insert plain text through the editor's own input path. Never replace
      // existing text, attachments, or a selection in another editing host.
      if (!editingHost(el) || !/^(?:<br>|<(p|div)>(?:<br>)?<\/\1>)?$/.test(el.innerHTML))
        return { error: "Only empty editors can be filled; preserve the existing draft." };
      if (!value) return { text: "Editor already empty." };
      const selection = document.getSelection();
      if (!selection) return { error: "Cannot select editor." };
      selection.selectAllChildren(el);
      if (!document.execCommand("insertText", false, value))
        return { error: "Editor rejected input; check with see." };
      await sleep(0);
      if (!current() || editorText(el) !== value.replace(/\r\n?/g, "\n"))
        return { error: "Editor text not confirmed; check with see before retrying." };
      entry.draft = draft(el);
      return { text: "Editor text verified." };
    }
    let confirmed;
    if (el instanceof HTMLSelectElement) {
      const options = Array.from(el.options).filter(o => o.value === value || o.label === value);
      if (el.multiple || options.length !== 1 || options[0].matches(":disabled"))
        return { error: "Need one unambiguous, enabled option (label or value) in a single select." };
      const option = options[0];
      el.selectedIndex = option.index;
      confirmed = () => current() && el.selectedOptions[0] === option;
    } else if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
      const previous = el.value;
      el.value = value;
      if (el.value !== value) {
        el.value = previous;
        return { error: "Field did not accept that value." };
      }
      confirmed = () => current() && el.value === value;
    } else return { error: "Unsupported field." };
    for (const type of ["input", "change"]) {
      if (!confirmed()) break;
      el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
    }
    await sleep(0);
    if (!confirmed()) return { error: "Value not confirmed after fill; check with see." };
    entry.draft = draft(el);
    return { text: "Field value verified." };
  } catch {
    return { error: "Page operation failed; check state with see before retrying." };
  }
}
