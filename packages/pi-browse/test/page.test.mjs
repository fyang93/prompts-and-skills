import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { page } from "../chrome/page.js";

// No extension or user profile. Recreate the function from source, as Chrome does.
function inPage(name, scenario) {
  test(name, t => {
    const dir = mkdtempSync(join(tmpdir(), "pi-page-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const html = `<meta charset=utf-8><title>Portal</title><body><script>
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
      (${scenario})().then(() => document.body.textContent = "PASS",
        e => document.body.textContent = e.message + " " + e.stack.replace(/data:.*?:([0-9]+:[0-9]+)/g, "$1"));
    </script>`;
    const chrome = spawnSync(process.env.CHROME || "google-chrome", [
      "--headless", "--disable-background-networking", "--disable-extensions", "--no-first-run",
      "--user-data-dir=" + dir, "--virtual-time-budget=9000", "--dump-dom",
      "data:text/html;base64," + Buffer.from(html).toString("base64"),
    ], { encoding: "utf8", timeout: 15000 });
    if (!process.env.CHROME && chrome.error?.code === "ENOENT") return t.skip("Set CHROME to run DOM tests");
    assert.ifError(chrome.error);
    assert.equal(chrome.status, 0, chrome.stderr);
    assert.match(chrome.stdout, /<body>PASS<\/body>/);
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

inPage("wait for rendered text, not hidden text or source; timeout is an error", async () => {
  document.body.innerHTML = '<p hidden>Receipt</p><div style="opacity:0">Receipt</div>';
  const p = document.querySelector("p");
  setTimeout(() => { p.hidden = false; }, 300);
  check((await run("wait", { match: "receipt" })).text && !p.hidden);
  check((await run("wait", { match: "missing" })).error);
  check((await run("wait")).error);
});
