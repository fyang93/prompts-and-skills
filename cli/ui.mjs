import { styleText } from "node:util";
import { GroupMultiSelectPrompt } from "@clack/core";
import { cancel, confirm, intro, isCancel, note, outro, select } from "@clack/prompts";
import { removedResources } from "./files.mjs";
import { installation, removalState } from "./install.mjs";

const categories = { skills: "Skills", prompts: "Prompts", packages: "Packages" };
const absent = new Set(["new", "unknown", "different source"]);

function states(item, scopes) {
  return scopes.map(scope => ({ scope, ...installation(item, scope) }));
}

function charWidth(ch) {
  const code = ch.codePointAt(0);
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x20000 && code <= 0x3fffd)
  ) return 2;
  return 1;
}

function displayWidth(text) {
  let width = 0;
  for (const ch of text) width += charWidth(ch);
  return width;
}

function truncate(text, maxWidth) {
  if (displayWidth(text) <= maxWidth) return text;
  let width = 0;
  let out = "";
  for (const ch of text) {
    const w = charWidth(ch);
    if (width + w > maxWidth - 1) break;
    out += ch;
    width += w;
  }
  return out.trimEnd() + "…";
}

const statusLabels = {
  current: "",
  registered: "",
  "update available": "update",
};

function formatBadge(s) {
  const parts = [s.scope.label.toLowerCase()];
  const status = statusLabels[s.status] ?? s.status;
  if (status) parts.push(status);
  if (s.managed === false) parts.push("ext");
  return `[${parts.join(", ")}]`;
}

export function resourceLabel(item, scopes, snapshot = states(item, scopes)) {
  const badges = snapshot.filter(s => s.status !== "new").map(formatBadge);
  const title = [item.name, ...badges].join(" ");
  // Prefix is "│    ◻ " (7 visible columns), separator is " — " (3), safety margin (1).
  const available = (process.stdout.columns || 80) - displayWidth(title) - 11;
  if (available <= 2) return title;
  const text = item.description.replace(/\s+/g, " ").trim();
  return text ? `${title} — ${truncate(text, available)}` : title;
}

export function picker(resources, scopes, target) {
  const options = {};
  const initialValues = [];
  for (const item of [...resources, ...removedResources(resources, target)]) {
    const snapshot = states(item, scopes);
    const inTarget = snapshot.find(s => s.scope === target && !absent.has(s.status));
    const external = inTarget?.managed === false || (item.kind === "prompts" && inTarget?.status === "update available");
    const inOther = snapshot.some(s => s.scope !== target && !absent.has(s.status));
    const group = (options[categories[item.kind]] ??= []);
    group.push({
      value: item,
      label: resourceLabel(item, scopes, snapshot),
      tinted: Boolean(external || (!inTarget && inOther)),
    });
    if (inTarget && !external) initialValues.push(item);
  }
  return { options, initialValues };
}

function pickResources(message, list) {
  const bar = (color) => styleText(color, "│");
  const prompt = new GroupMultiSelectPrompt({
    options: list.options,
    initialValues: list.initialValues,
    selectableGroups: false,
    required: false,
    render() {
      const selected = this.value ?? [];
      if (this.state === "submit") {
        const names = this.options
          .filter(opt => !opt.group && selected.includes(opt.value))
          .map(opt => styleText("dim", opt.value.name))
          .join(styleText("dim", ", "));
        return `${styleText("green", "◇")}  ${message}\n${bar("gray")}  ${names}`;
      }
      if (this.state === "cancel") {
        return `${styleText("red", "■")}  ${message}\n${bar("gray")}`;
      }
      const lines = [`${styleText("cyan", "◆")}  ${message}`];
      const prefix = `${bar("cyan")}  `;
      for (let i = 0; i < this.options.length; i++) {
        const opt = this.options[i];
        if (opt.group === true) {
          lines.push(`${prefix} ${opt.label}`);
          continue;
        }
        const checked = selected.includes(opt.value);
        const active = i === this.cursor;
        const tinted = opt.tinted;
        const bullet = checked
          ? styleText("green", "◼")
          : tinted
            ? styleText("green", "◻")
            : active
              ? styleText("cyan", "◻")
              : styleText("dim", "◻");
        const text = active || checked ? opt.label : styleText("dim", opt.label);
        lines.push(`${prefix}  ${bullet} ${text}`);
      }
      lines.push(`${bar("cyan")}  ${styleText("dim", "↑/↓ to navigate • Space: select • Enter: confirm")}`);
      lines.push(styleText("cyan", "└"));
      return lines.join("\n");
    },
  });
  return prompt.prompt();
}

export function changes(initial, checked) {
  return {
    selected: checked.filter(item => !initial.includes(item)),
    remove: initial.filter(item => !checked.includes(item)),
  };
}

export async function chooseScope(scopes, options) {
  intro("pibuff — Give your Pi a buff.");
  const scope = options.scope ?? await select({
    message: "Which scope do you want to manage?",
    options: scopes.map(value => ({
      value, label: value.label,
      hint: value.label === "Project" ? "This project only" : "All your projects",
    })),
  });
  if (isCancel(scope)) return cancel("Cancelled.");
  return scope;
}

export async function choose(resources, scopes, options) {
  const scope = await chooseScope(scopes, options);
  if (!scope) return;
  let selected = options.selected, remove = [];
  if (!selected) {
    const list = picker(resources, scopes, scope);
    const checked = await pickResources(`${scope.label} · Check to install, uncheck to uninstall`, list);
    if (isCancel(checked)) return cancel("Cancelled.");
    ({ selected, remove } = changes(list.initialValues, checked));
    if (!selected.length && !remove.length) return outro("No changes.");
  }

  let localPackages = false;
  for (const [action, items] of [["Install", selected], ["Uninstall", remove]]) {
    if (!items.length) continue;
    const summary = items.map(item => {
      const { status, path, error, locks } = action === "Uninstall" ? removalState(item, scope) : installation(item, scope);
      if (scope.label === "Project" && item.kind === "packages" && ["new", "registered"].includes(status)) {
        localPackages = true;
      }
      const warning = locks?.length ? ` (also removes ${locks.join(", ")})` : "";
      return `${categories[item.kind]} · ${item.name} (${status})\n  ${error?.message ?? path}${warning}`;
    });
    note(summary.join("\n"), `${action} · ${scope.label}`);
  }
  const approved = options.yes || await confirm({
    message: localPackages
      ? "Trust project files for these Pi commands (--local --approve) and apply changes?"
      : "Apply these changes?",
    initialValue: !remove.length,
  });
  if (approved !== true) return cancel("Cancelled.");
  return { selected, remove, scope };
}
