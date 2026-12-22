import { cancel, confirm, groupMultiselect, intro, isCancel, note, outro, select } from "@clack/prompts";
import { installation } from "./install.mjs";

const categories = { skills: "Skills", prompts: "Prompts", packages: "Packages" };
const absent = new Set(["new", "unknown", "different source"]);

function states(item, scopes) {
  return scopes.map(scope => ({ scope, ...installation(item, scope) }));
}

export function resourceLabel(item, scopes, snapshot = states(item, scopes)) {
  const badges = snapshot.filter(s => s.status !== "new").map(s =>
    `${s.scope.label}: ${s.status}${s.managed === false ? " (external)" : ""}`);
  const title = [item.name, ...badges].join(" · ");
  const width = Math.max(12, (process.stdout.columns || 80) - title.length - 12);
  const text = item.description;
  return title + " — " + (text.length > width ? text.slice(0, width - 1) + "…" : text);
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
