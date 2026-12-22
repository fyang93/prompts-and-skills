import { resources } from "./catalog.mjs";

const kinds = new Map([["--skill", "skills"], ["--prompt", "prompts"], ["--package", "packages"]]);

export const help = `Usage: pibuff [options]

  --skill NAME...     Select skills
  --prompt NAME...    Select prompts
  --package NAME...   Select packages
  --all               Select all resources
  --project | --global
  -y, --yes           Skip confirmation (trust project files for local package installs)
  -h, --help          Show this help

With no selectors, toggle installed resources on or off.
Selectors only install; omitted resources are left alone.
Quote '*' to select a whole category. Omitted steps are interactive.
Example: pibuff --skill transcribe agent-link --prompt sharpen --project -y

${Array.from(kinds, ([flag, kind]) =>
  flag + " " + resources.filter(r => r.kind === kind).map(r => r.name).join(", ")
).join("\n")}`;

export function parseOptions(args) {
  const chosen = new Set();
  let scope, all = false, yes = false;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "-h" || flag === "--help") return { help: true };
    if (flag === "-y" || flag === "--yes") {
      yes = true;
    } else if (flag === "--all") {
      all = true;
    } else if (flag === "--project" || flag === "--global") {
      const label = flag === "--project" ? "Project" : "Global";
      if (scope && scope !== label) throw new Error("Choose either --project or --global, not both.");
      scope = label;
    } else if (kinds.has(flag)) {
      const start = i;
      while (i + 1 < args.length && !args[i + 1].startsWith("-")) {
        const name = args[++i];
        const matches = resources.filter(r => r.kind === kinds.get(flag) && (name === "*" || r.name === name));
        if (!matches.length) throw new Error(`Unknown ${flag.slice(2)}: ${name}. See --help.`);
        for (const item of matches) chosen.add(item);
      }
      if (i === start) throw new Error(`${flag} requires at least one name or '*'.`);
    } else {
      throw new Error(`Unexpected argument: ${flag}. See --help.`);
    }
  }
  if (all && chosen.size) throw new Error("Use --all or individual resource selectors, not both.");
  const selected = all ? resources : chosen.size ? resources.filter(r => chosen.has(r)) : undefined;
  return { selected, scope, yes };
}
