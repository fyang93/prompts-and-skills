import { styleText } from "node:util";
import { cancel, confirm, groupMultiselect, intro, isCancel, note, outro, select } from "@clack/prompts";
import { installation } from "./install.mjs";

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
  const plainTitle = [item.name, ...badges].join(" ");
  const title = [item.name, ...badges.map(badge => styleText("green", badge))].join(" ");
  // @clack/core's wrapTextWithPrefix counts ANSI escape bytes in prefix.length:
  // outer "│  " is 13 bytes (+ 4 visible cols for "  ◼ ") vs inner "  " + " " = 12 bytes.
  const maxLabel = (process.stdout.columns || 80) - 18;
  const available = maxLabel - displayWidth(plainTitle) - 3;
  if (available <= 2) return title;
  const text = item.description.replace(/\s+/g, " ").trim();
  return text ? `${title} — ${truncate(text, available)}` : title;
}

export function picker(resources, scopes, target) {
  const options = {};
  const initialValues = [];
  for (const item of resources) {
    const snapshot = states(item, scopes);
    const group = (options[categories[item.kind]] ??= []);
    group.push({ value: item, label: resourceLabel(item, scopes, snapshot) });
    if (snapshot.some(s => s.scope === target && !absent.has(s.status))) initialValues.push(item);
  }
  return { options, initialValues };
}

export function changes(initial, checked) {
  return {
    selected: checked.filter(item => !initial.includes(item)),
    remove: initial.filter(item => !checked.includes(item)),
  };
}

export async function choose(resources, scopes, options) {
  intro("pibuff — Give your Pi a buff.");
  const scope = options.scope ?? await select({
    message: "Which scope do you want to manage?",
    options: scopes.map(value => ({
      value, label: value.label,
      hint: value.label === "Project" ? "This project only" : "All your projects",
    })),
  });
  if (isCancel(scope)) return cancel("Cancelled.");

  let selected = options.selected, remove = [];
  if (!selected) {
    const list = picker(resources, scopes, scope);
    const checked = await groupMultiselect({
      message: `${scope.label} · Check to install, uncheck to uninstall`,
      ...list,
      selectableGroups: false,
      required: false,
    });
    if (isCancel(checked)) return cancel("Cancelled.");
    ({ selected, remove } = changes(list.initialValues, checked));
    if (!selected.length && !remove.length) return outro("No changes.");
  }

  let localPackages = false;
  for (const [action, items] of [["Install", selected], ["Uninstall", remove]]) {
    if (!items.length) continue;
    const summary = items.map(item => {
      const { status, path, error } = installation(item, scope);
      if (scope.label === "Project" && item.kind === "packages" && ["new", "registered"].includes(status)) {
        localPackages = true;
      }
      return `${categories[item.kind]} · ${item.name} (${status})\n  ${error?.message ?? path}`;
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
