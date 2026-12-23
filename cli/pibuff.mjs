#!/usr/bin/env node
import { cancel, intro, isCancel, log, multiselect, outro, spinner } from "@clack/prompts";
import { loadCatalog } from "./catalog.mjs";
import { removedResources } from "./files.mjs";
import { install, installationScopes, uninstall } from "./install.mjs";
import { choose } from "./ui.mjs";
import { checkUpdate, update } from "./updates.mjs";
import { formatHelp, parseOptions } from "./options.mjs";

async function manageUpdates(options, scopes, interactive, catalog) {
  const updating = options.command === "update";
  if (!interactive && updating && !options.yes) {
    throw new Error("Without a terminal, specify --yes for update.");
  }
  const targets = options.scope ? [options.scope] : scopes;
  if (interactive) intro("pibuff — Give your Pi a buff.");
  const pending = [];
  function fail(label, error) {
    process.exitCode = 1;
    console.error(`${label} — failed: ${error.message}`);
  }
  for (const scope of targets) {
    console.log(scope.label + ":");
    let found = false;
    for (const item of options.selected ?? [...catalog.resources, ...removedResources(catalog.resources, scope)]) {
      const label = `${item.kind}/${item.name}`;
      try {
        const state = checkUpdate(item, scope);
        if (state.status === "new" && !options.selected) continue;
        found = true;
        if (catalog.warning && item.kind !== "packages" && ["update available", "current"].includes(state.status)) {
          console.log(`${label} — ${updating ? "skipped: " : ""}upstream unavailable`);
          continue;
        }
        const status = state.status === "new" ? "not installed" : state.status;
        if (updating && (status === "update available" || status === "incomplete update")) {
          pending.push({ scope, item, state, label });
          const action = status === "incomplete update" ? "resume update" : "update";
          console.log(`${label} — ${action} → ${state.path}`);
        } else {
          console.log(`${label} — ${updating ? "skipped: " : ""}${status}`);
        }
      } catch (error) {
        found = true;
        fail(targets.length > 1 ? `[${scope.label}] ${label}` : label, error);
      }
    }
    if (!found) console.log("No installed resources.");
  }
  if (!pending.length) return;
  let chosen = pending;
  if (!options.yes) {
    chosen = await multiselect({
      message: "Select updates to apply (skills & packages selected by default)",
      options: pending.map(entry => ({
        value: entry,
        label: targets.length > 1 ? `[${entry.scope.label}] ${entry.label}` : entry.label,
        hint: entry.state.path,
      })),
      initialValues: pending.filter(entry => entry.item.kind !== "prompts"),
      required: false,
    });
    if (isCancel(chosen)) return cancel("Cancelled.");
    if (!chosen.length) {
      if (interactive) outro("No updates selected.");
      return;
    }
  }
  for (const { scope, item, state, label } of chosen) {
    const outputLabel = targets.length > 1 ? `[${scope.label}] ${label}` : label;
    try {
      console.log(`${outputLabel} — ${update(item, scope, state)}`);
    } catch (error) {
      fail(outputLabel, error);
    }
  }
  if (interactive) outro("Restart Pi or run /reload to load updates.");
}

async function main() {
  const catalog = loadCatalog();
  if (catalog.warning) console.error(`Warning: ${catalog.warning}`);
  const args = parseOptions(process.argv.slice(2), catalog.resources);
  if (args.help) return console.log(formatHelp(catalog.resources));

  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  const scopes = installationScopes();
  const options = { ...args, scope: scopes.find(scope => scope.label === args.scope) };
  if (options.command) return manageUpdates(options, scopes, interactive, catalog);
  if (!interactive && !(options.selected && options.scope && options.yes)) {
    throw new Error("Without a terminal, specify resources, --project or --global, and --yes. See --help.");
  }
  const plan = interactive ? await choose(catalog.resources, scopes, options) : options;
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
