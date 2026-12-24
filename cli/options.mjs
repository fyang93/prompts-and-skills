import { resources } from "./catalog.mjs";

const kinds = new Map([["--skill", "skills"], ["--prompt", "prompts"], ["--package", "packages"]]);

export function formatHelp(catalog = resources) {
  return `Usage: pibuff [check | update] [options]

  check               Report installed resources and available updates (read-only)
  update              Update selected resources via pi and skills; prompts are opt-in

  --skill NAME...     Select skills
  --prompt NAME...    Select prompts
  --package NAME...   Select packages
  --all               Select all resources
  -p, --project | -g, --global
  -y, --yes           Skip confirmation (trust project files for local Pi commands)
  -h, --help          Show this help

Without a command, toggle resources or use selectors to install only.
Check and update default to all installed resources in both scopes (Project and Global).
Without a terminal, add -y for update, and specify scope and resources for installs.
Quote '*' to select a whole category. Omitted steps are interactive.
Example: pibuff --skill transcribe agent-link --prompt sharpen --project -y

${Array.from(kinds, ([flag, kind]) =>
  flag + " " + catalog.filter(r => r.kind === kind).map(r => r.name).join(", ")
).join("\n")}`;
}

export const help = formatHelp(resources);

export function updateCommand(args) {
  return ["check", "update"].includes(args[0]) ? args[0] : undefined;
}

export function parseOptions(args, catalog = resources) {
  const command = updateCommand(args);
  const chosen = new Set();
  let scope, all = false, yes = false;
  for (let i = command ? 1 : 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "-h" || flag === "--help") return { help: true };
    if (flag === "-y" || flag === "--yes") {
      yes = true;
    } else if (flag === "--all") {
      all = true;
    } else if (flag === "-p" || flag === "--project" || flag === "-g" || flag === "--global") {
      const label = flag === "-p" || flag === "--project" ? "Project" : "Global";
      if (scope && scope !== label) throw new Error("Choose either --project or --global, not both.");
      scope = label;
    } else if (kinds.has(flag)) {
      const start = i;
      while (i + 1 < args.length && !args[i + 1].startsWith("-")) {
        const name = args[++i];
        const matches = catalog.filter(r => r.kind === kinds.get(flag) && (name === "*" || r.name === name));
        if (!matches.length) throw new Error(`Unknown ${flag.slice(2)}: ${name}. See --help.`);
        for (const item of matches) chosen.add(item);
      }
      if (i === start) throw new Error(`${flag} requires at least one name or '*'.`);
    } else {
      throw new Error(`Unexpected argument: ${flag}. See --help.`);
    }
  }
  if (all && chosen.size) throw new Error("Use --all or individual resource selectors, not both.");
  const selected = all ? catalog : chosen.size ? catalog.filter(r => chosen.has(r)) : undefined;
  return { command, selected, all, scope, yes };
}
