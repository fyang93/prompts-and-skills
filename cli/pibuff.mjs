#!/usr/bin/env node
import { log, outro, spinner } from "@clack/prompts";
import { resources } from "./catalog.mjs";
import { install, installationScopes, uninstall } from "./install.mjs";
import { choose } from "./ui.mjs";
import { help, parseOptions } from "./options.mjs";

async function main() {
  const args = parseOptions(process.argv.slice(2));
  if (args.help) return console.log(help);

  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  const scopes = installationScopes();
  const options = { ...args, scope: scopes.find(scope => scope.label === args.scope) };
  if (!interactive && !(options.selected && options.scope && options.yes)) {
    throw new Error("Without a terminal, specify resources, --project or --global, and --yes. See --help.");
  }
  const plan = interactive ? await choose(resources, scopes, options) : options;
  if (!plan) return;
  if (!interactive) console.log(plan.scope.label + ":");

  let failed = 0;
  const { selected, remove = [], scope } = plan;
  for (const item of [...selected, ...remove]) {
    const removing = remove.includes(item);
    const label = `${item.kind}/${item.name}`;
    const progress = interactive ? spinner() : null;
    progress?.start(`${removing ? "Uninstalling" : "Installing"} ${label}`);
    try {
      const result = await (removing ? uninstall : install)(item, scope);
      const message = `${label} — ${result}`;
      if (progress) progress.stop(message);
      else console.log(message);
    } catch (error) {
      failed++;
      if (progress) {
        progress.error(`${label} — failed`);
        log.error(error.message);
      } else console.error(`${label} — failed: ${error.message}`);
    }
  }
  if (failed) process.exitCode = 1;
  if (interactive) outro(failed ? `${failed} failed. Review the errors above.` : "Done! Restart Pi or run /reload.");
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
