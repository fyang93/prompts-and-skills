import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isolated, launch, until } from "../bench/chrome.mjs";
import { page } from "../chrome/page.js";

// No extension or user profile. Recreate the function from source, as Chrome does.
function inPage(name, scenario) {
  test(name, async t => {
    const dir = mkdtempSync(join(tmpdir(), "pi-page-"));
    let chrome;
    t.after(async () => {
      await chrome?.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    });
    try {
      chrome = await launch(isolated(dir));
    } catch (error) {
      if (!process.env.CHROME && error.message.includes("spawn google-chrome ENOENT")) return t.skip("Set CHROME to run DOM tests");
      throw error;
    }
    // During headless startup focus() can change activeElement without firing
    // onfocus. Wait for an actual focused document before exercising handlers.
    const tab = await chrome.open("about:blank");
    await until(() => chrome.evaluate(tab, "document.hasFocus()"), "page focus");
    const result = await chrome.evaluate(tab, `(async () => {
      document.title = "Portal";
      const run = (op, opts) => (${page})({session:"A", op, ...opts});
      const check = (ok, detail) => { if (!ok) throw Error(detail || "check failed"); };
      const see = async opts => {
        const result = await run("see", opts);
        check(result.text, result.error);
        return result.text;
      };
      const refOf = (s, label) => {
        const ref = s.split("\\n").find(l => l.includes(label) && l.startsWith("["))
          ?.match(/^\\[(\\w+)\\]/)?.[1];
        check(ref, label + " not found: " + s);
        return ref;
      };
      await (${scenario})();
      return "PASS";
    })()`);
    assert.equal(result, "PASS");
  });
}

inPage("live draft, labels, states, feedback, hidden data and character paging", async () => {
  document.body.innerHTML = `
    <h2>Expense</h2><label>Purpose <input></label>
    <textarea aria-label="Note">old note</textarea>
    <input value="private" type=password><input type=hidden value="private">
    <input type=checkbox checked disabled><button aria-pressed="true">Help</button>
    <div hidden><button>private</button></div><div style="display:none">private</div>
    <details><summary>Details</summary>private</details>
    <p>${"x".repeat(5000)}content-end</p>
    <p role=alert>Save <b>failed</b>: retry</p><output>Result #42</output>`;
  document.querySelector("input").value = "current";
  document.querySelector("textarea").value = "new note";
  const s = await see();
  for (const term of ["Portal", "Expense", "Purpose", "current", "Note", "new note",
    "password", "checked", "disabled", "pressed=true", "Save failed", "Result #42"]) check(s.includes(term), s);
  check(!/private|old note|content-end/.test(s), s);
  const offset = Number(s.match(/offset=(\d+)/)?.[1]);
  check(offset && (await see({ offset })).endsWith("content-end"));
  const filtered = await see({ match: "FAILED" });
  check(filtered.includes("Save failed") && !filtered.includes("current"), filtered);
  check((await see({ match: "failed", offset: 5, limit: 6 })).startsWith("failed"));
  check((await run("see", { limit: -1 })).error);
});

inPage("same node across reads and reorders, never a clone, recycled node or another session", async () => {
  document.body.innerHTML = "<button>Pay</button><button>Cancel</button>";
  const [pay, cancel] = document.querySelectorAll("button");
  const clicks = [];
  document.addEventListener("click", e => clicks.push(e.target));
  const ref = refOf(await see(), "Pay");
  document.body.prepend(cancel);
  check(refOf(await see({ match: "Pay" }), "Pay") === ref);
  const other = refOf(await see({ session: "B" }), "Pay");
  check((await run("click", { ref: other })).error);
  check((await run("click", { ref, expectedUrl: "https://wrong.invalid/" })).error);
  check((await run("click", { ref })).text && clicks.length === 1 && clicks[0] === pay);
  pay.setAttribute("aria-pressed", "true");
  check((await run("click", { ref })).error && clicks.length === 1);
  pay.removeAttribute("aria-pressed");
  pay.disabled = true;
  check((await run("click", { ref })).error);
  pay.disabled = false;
  pay.hidden = true;
  check((await run("click", { ref })).error);
  pay.hidden = false;
  pay.textContent = "Delete";
  check((await run("click", { ref })).error);
  const changed = refOf(await see(), "Delete");
  check(changed !== ref);
  pay.replaceWith(pay.cloneNode(true));
  await see();
  check((await run("click", { ref: changed })).error && clicks.length === 1);
});

inPage("verify actual field effects and key delivery; reject ambiguous options and lost focus", async () => {
  document.body.innerHTML = `<input placeholder="Query"><input readonly placeholder="Locked">
    <select aria-label="Dept"><option>One</option><option value=2>Two</option><option>One</option></select>`;
  const input = document.querySelector("input");
  const select = document.querySelector("select");
  const s = await see();
  const ref = refOf(s, "Query");
  const events = [];
  input.oninput = () => events.push("input");
  input.onchange = () => events.push("change");
  input.onkeydown = e => events.push(e.key);
  check((await run("fill", { ref, value: "test" })).text && input.value === "test");
  check((await run("press", { ref, value: "Enter" })).text && events.join() === "input,change,Enter");
  check((await run("fill", { ref: refOf(s, "Locked"), value: "test" })).error);
  const dept = refOf(s, "Dept");
  check((await run("fill", { ref: dept, value: "One" })).error);
  check((await run("fill", { ref: dept, value: "Two" })).text && select.value === "2");
  input.value = "user edit";
  check((await run("fill", { ref, value: "stale" })).error && input.value === "user edit");
  input.oninput = () => { input.value = "reset"; };
  const refreshed = refOf(await see(), "Query");
  check((await run("fill", { ref: refreshed, value: "rejected" })).error && input.value === "reset");
  input.blur();
  input.onfocus = () => input.replaceWith(input.cloneNode());
  check((await run("press", { ref: refOf(await see(), "Query"), value: "Enter" })).error);
});

inPage("a filtered or clipped read cannot silently approve changing form data", async () => {
  document.body.innerHTML = `<form id=f><input aria-label=Amount value=12>
    <button>Save</button></form><textarea form=f aria-label=Note>old</textarea>
    <form><input aria-label=Other></form>`;
  let posts = 0;
  document.onsubmit = e => { e.preventDefault(); posts++; };
  const input = document.querySelector("input");
  const note = document.querySelector("textarea");
  const save = refOf(await see(), "Save");
  const click = () => run("click", { ref: save });
  input.value = "345";
  check((await click()).error && posts === 0);
  await see({ match: "Save" });
  check((await click()).error && posts === 0);
  await see({ match: "Amount", limit: 5 });
  check((await click()).error && posts === 0);
  await see({ match: "Amount" });
  note.value = "new";
  check((await click()).error && posts === 0);
  await see({ match: "Note" });
  document.querySelector("[aria-label=Other]").value = "unrelated";
  check((await click()).text && posts === 1);
  input.remove();
  check((await click()).error && posts === 1);
});

inPage("select fills bind the observed options, including changes during focus and input", async () => {
  document.body.innerHTML = '<form><select name=payee><option>Choose</option>' +
    '<option value=Alice>Alice</option></select><button>Pay</button></form>';
  const select = document.querySelector("select");
  const alice = select.options[1];
  const posted = [];
  document.onsubmit = e => { e.preventDefault(); posted.push(new FormData(e.target).get("payee")); };
  const fill = ref => run("fill", { ref, value: "Alice" });
  const before = await see();
  const pay = refOf(before, "Pay");
  const old = refOf(before, "payee");
  alice.label = "Bob";
  check((await fill(old)).error && select.selectedIndex === 0);
  check((await run("click", { ref: pay })).error && !posted.length);

  alice.label = "Alice";
  alice.disabled = true;
  const disabled = refOf(await see(), "payee");
  alice.disabled = false;
  check((await fill(disabled)).error && select.selectedIndex === 0);
  const next = refOf(await see(), "payee");
  select.onfocus = () => { alice.value = "wrong"; };
  const result = await fill(next);
  check(result.error && alice.value === "wrong" && select.selectedIndex === 0, "focus remapped payee");
  select.onfocus = null;
  alice.value = "001";
  select.oninput = () => { alice.value = "wrong"; };
  check((await fill(refOf(await see(), "payee"))).error && alice.value === "wrong");
  check((await run("click", { ref: pay })).error && !posted.length);

  select.selectedIndex = 0;
  alice.value = "001";
  select.oninput = () => { alice.label = "Bob"; };
  check((await fill(refOf(await see(), "payee"))).error && alice.label === "Bob");
  check((await run("click", { ref: pay })).error && !posted.length);

  select.oninput = null;
  select.selectedIndex = 0;
  alice.label = "Alice";
  const fresh = await see();
  check((await fill(refOf(fresh, "payee"))).text);
  check((await run("click", { ref: refOf(fresh, "Pay") })).text && posted.join() === "001");
});

inPage("old refs cannot follow a button to another form with identical action and fields", async () => {
  document.body.innerHTML = '<form id=f><button>Send</button></form><form id=g></form>';
  const button = document.querySelector("button");
  const posted = [];
  document.onsubmit = e => { e.preventDefault(); posted.push(e.target.id); };
  const ref = refOf(await see(), "Send");
  button.setAttribute("form", "g");
  check((await run("click", { ref })).error && !posted.length);
  check((await run("press", { ref, value: "Enter" })).error);
  const fresh = refOf(await see(), "Send");
  check(fresh !== ref && (await run("click", { ref })).error);
  check((await run("click", { ref: fresh })).text && posted.join() === "g");
  const g = document.querySelector("#g");
  g.replaceWith(g.cloneNode());
  check((await run("click", { ref: fresh })).error && posted.length === 1);
});

inPage("native form=null is not a fallback to the ancestor, including across focus", async () => {
  document.body.innerHTML = '<form><input form=missing aria-label=Memo value=draft></form>';
  const input = document.querySelector("input");
  const ref = refOf(await see(), "Memo");
  input.onfocus = () => input.removeAttribute("form");
  check((await run("fill", { ref, value: "new" })).error && input.value === "draft");
  const fresh = refOf(await see(), "Memo");
  check((await run("fill", { ref: fresh, value: "new" })).text && input.value === "new");
});

inPage("a multiselect must still have the complete observed selection at submit", async () => {
  document.body.innerHTML = '<form><select name=people multiple><option selected>A</option>' +
    '<option selected>B</option><option>C</option></select><button>Send</button></form>';
  const posted = [];
  document.onsubmit = e => { e.preventDefault(); posted.push(new FormData(e.target).getAll("people").join()); };
  const ref = refOf(await see(), "Send");
  const options = document.querySelector("select").options;
  options[2].selected = true;
  check((await run("click", { ref })).error && !posted.length);
  check((await run("press", { ref, value: "Enter" })).error);
  await see();
  options[2].value = "D";
  check((await run("click", { ref })).error && !posted.length);
  await see();
  check((await run("click", { ref })).text && posted.join() === "A,B,D");
});

inPage("paged controls need a gap-free read of the same draft, even across the 20k limit", async () => {
  document.body.innerHTML = '<form><button>Send</button><textarea aria-label=Draft></textarea></form>';
  const note = document.querySelector("textarea");
  note.value = "a".repeat(24000);
  const submit = { ref: refOf(await see({ match: "Send" }), "Send") };
  let posts = 0;
  document.onsubmit = e => { e.preventDefault(); posts++; };
  const read = offset => see({ offset, match: "Draft", limit: 14000 });
  const old = refOf(await read(0), "Draft");
  await read(14001);
  check((await run("click", submit)).error && !posts);
  check((await run("fill", { ref: old, value: "oops" })).error);
  note.value = "b" + note.value.slice(1);
  await read(14000);
  check((await run("click", submit)).error && !posts);
  const ref = refOf(await read(0), "Draft");
  check(ref !== old);
  await read(13999);
  check((await run("click", submit)).text && posts === 1);
  check((await run("fill", { ref, value: "short" })).text && note.value === "short");
});

inPage("a form's submit handler must not receive an unobserved editor draft", async () => {
  document.body.innerHTML = '<form><div role=textbox aria-label=Chat contenteditable><br></div><button>Send</button></form>';
  const posted = [];
  const editor = document.querySelector("div");
  document.onsubmit = e => { e.preventDefault(); posted.push(editor.innerText); };
  const initial = await see();
  const send = { ref: refOf(initial, "Send") };
  check((await run("fill", { ref: refOf(initial, "Chat"), value: "draft" })).text);
  editor.innerText = "user edit";
  check((await run("click", send)).error && !posted.length);
  await see({ match: "Chat" });
  check((await run("click", send)).text && posted.join() === "user edit");
});

inPage("insert literal text in an empty editor without overwriting a draft or attachment", async () => {
  document.body.innerHTML = '<div role=textbox aria-label=Chat contenteditable><p><br></p></div>' +
    '<div contenteditable aria-label=Attachment><img alt="photo"></div><input value="elsewhere">';
  const editor = document.querySelector("div");
  const input = document.querySelector("input");
  const value = "Hello <b>world</b> & 你好";
  const fill = ref => run("fill", { ref, value });
  const before = await see();
  const ref = refOf(before, "Chat");
  check((await fill(refOf(before, "Attachment"))).error && document.querySelector("img"));
  editor.innerText = "human";
  check((await fill(ref)).error && editor.innerText === "human");
  check((await fill(refOf(await see(), "Chat"))).error && editor.innerText === "human");
  editor.innerHTML = "<p><br></p>";
  input.select();
  const events = [];
  editor.oninput = () => events.push(editor.innerText);
  const filled = await fill(refOf(await see(), "Chat"));
  check(filled.text && editor.innerText === value && !editor.querySelector("b"), JSON.stringify([filled,editor.innerHTML]));
  check(events.length === 1 && events[0] === value && input.value === "elsewhere");
  editor.innerHTML = "";
  const multiline = "Hello\n\nsecond line";
  const result = await run("fill", { ref: refOf(await see(), "Chat"), value: multiline });
  check(result.text && (await see()).includes(JSON.stringify(multiline)), JSON.stringify(result));
  editor.innerHTML = "";
  editor.oninput = () => { editor.innerText = "reset"; };
  check((await fill(refOf(await see(), "Chat"))).error && editor.innerText === "reset");
  input.focus();
  editor.innerHTML = "";
  editor.onfocus = () => { editor.innerText = "on focus"; };
  check((await fill(refOf(await see(), "Chat"))).error && editor.innerText === "on focus");
});

inPage("wait for rendered text, not hidden text or source; timeout is an error", async () => {
  document.body.innerHTML = '<p hidden>Receipt</p><div style="opacity:0">Receipt</div>';
  const p = document.querySelector("p");
  setTimeout(() => { p.hidden = false; }, 300);
  check((await run("wait", { match: "receipt" })).text && !p.hidden);
  check((await run("wait", { match: "missing" })).error);
  check((await run("wait")).error);
});
