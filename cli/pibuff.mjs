#!/usr/bin/env node
import { cancel, intro, isCancel, log, multiselect, outro, spinner } from "@clack/prompts";
import { loadCatalog } from "./catalog.mjs";
import { removedResources } from "./files.mjs";
import { install, installationScopes, uninstall } from "./install.mjs";
import { packageTips } from "./packages.mjs";
import { choose } from "./ui.mjs";
import { checkUpdate, update } from "./updates.mjs";
import { formatHelp, parseOptions, updateCommand } from "./options.mjs";

function createOutput(interactive, stderrTTY = process.stderr.isTTY) {
  let grouped = false;
  const reset = () => { grouped = false; };
  return {
    intro: message => interactive && intro(message),
    outro: message => interactive && outro(message),
    cancel: message => interactive && cancel(message),
    section() { reset(); },
    write(message) {
      if (interactive) log.message(message, { spacing: grouped ? 0 : 1 });
      else console.log(message);
      grouped = true;
    },
    warn(message) {
      reset();
      if (interactive) log.warn(message);
      else console.warn(message);
    },
    error(message) {
      reset();
      if (interactive && stderrTTY) log.error(message, { output: process.stderr });
      else console.error(message);
    },
    spinner(message) {
      reset();
      if (!interactive) return null;
      const s = spinner();
      s.start(message);
      return {
        stop: text => { reset(); s.stop(text); },
        error: text => { reset(); s.error(text); },
      };
    },
  };
}

function checkScopes(options, catalog, lookup) {
  return Promise.all(options.targets.map(async scope => {
    const items = options.selected ?? [...catalog.resources, ...removedResources(catalog.resources, scope)];
    const results = await Promise.all(items.map(async item => {
      try {
        return { item, state: await checkUpdate(item, scope, lookup) };
      } catch (error) {
        return { item, error };
      }
    }));
    return { scope, results };
  }));
}

async function loadCommand(argv, scopes, interactive, out) {
  function parse(resources) {
    const args = parseOptions(argv, resources);
    if (args.command === "update" && !interactive && !args.yes) {
      throw new Error("Without a terminal, specify --yes for update.");
    }
    const scope = scopes.find(scope => scope.label === args.scope);
    return { ...args, scope, targets: scope ? [scope] : scopes };
  }

  const controller = new AbortController();
  const lookup = packageTips(controller.signal);
  function prefetch(resources) {
    const { command, targets, selected } = parse(resources);
    if (!command) return;
    for (const scope of targets) {
      for (const item of selected ?? resources) {
        // Only warm the remote lookup. Report failures only for fresh selections.
        if (item.kind === "packages") checkUpdate(item, scope, lookup).catch(() => {});
      }
    }
  }

  try {
    const catalog = await loadCatalog({ onCached: updateCommand(argv) && prefetch });
    if (catalog.warning) console.error(`Warning: ${catalog.warning}`);
    const options = parse(catalog.resources);
    if (!options.command) return { catalog, options };

    out.intro("pibuff — Give your Pi a buff.");
    const promptSelect = options.command === "update" && interactive && !options.yes;
    const progress = promptSelect ? out.spinner("Checking for updates...") : null;
    const scopeResults = await checkScopes(options, catalog, lookup);
    return { catalog, options, scopeResults, progress };
  } finally {
    // A removed or retargeted extension must not hold the CLI open.
    controller.abort();
  }
}

async function manageUpdates({ options, catalog, scopeResults, progress }, interactive, out) {
  const { targets } = options;
  const updating = options.command === "update";
  const promptSelect = !!progress;
  const explicit = options.selected && !options.all;
  const pending = [];
  const skipped = [];
  const failures = [];
  function fail(label, error) {
    process.exitCode = 1;
    out.error(`${label} — failed: ${error.message}`);
  }
  for (const { scope, results } of scopeResults) {
    if (!promptSelect) {
      out.section();
      out.write(scope.label + ":");
    }
    let found = false;
    for (const { item, state, error } of results) {
      const label = `${item.kind}/${item.name}`;
      const outputLabel = targets.length > 1 ? `[${scope.label}] ${label}` : label;
      if (error) {
        found = true;
        failures.push({ label: outputLabel, error });
        continue;
      }
      if (state.status === "new" && !options.selected) continue;
      found = true;
      if (catalog.warning && item.kind === "prompts" && ["update available", "current"].includes(state.status)) {
        if (promptSelect) skipped.push(`${outputLabel} — upstream unavailable`);
        else out.write(`${label} — ${updating ? "skipped: " : ""}upstream unavailable`);
        continue;
      }
      const status = state.updateStatus ?? (state.status === "new" ? "not installed" : state.status);
      // An explicit package request can still ask Pi to resolve a ref or repair an install.
      const askPi = explicit && item.kind === "packages" &&
        ["ref managed by Pi", "missing checkout", "unknown upstream"].includes(status);
      if (updating && !promptSelect && !explicit && item.kind === "prompts" && status === "update available") {
        const flag = scope.label === "Project" ? "-p" : "-g";
        out.write(`${label} — skipped: no lockfile (use update ${flag} --prompt ${item.name} -y)`);
      } else if (updating && (status === "update available" || status === "incomplete update" || askPi)) {
        const hint = status === "update available" ? state.path : `${status} · ${state.path}`;
        pending.push({ scope, item, state, label, hint });
        if (!promptSelect) {
          out.write(`${label} — ${askPi ? "check & update" : "update"} → ${hint}`);
        }
      } else if (updating && status === "current" && (promptSelect || !explicit)) {
        continue;
      } else if (promptSelect) {
        skipped.push(`${outputLabel} — ${status}`);
      } else {
        out.write(`${label} — ${updating ? "skipped: " : ""}${status}`);
      }
    }
    if (!found && !promptSelect) out.write("No installed resources.");
  }
  const noUpdates = failures.length || skipped.length ? "Check complete." : "Up to date.";
  progress?.stop(pending.length ? `Found ${pending.length} update${pending.length === 1 ? "" : "s"}.` : noUpdates);
  for (const { label, error } of failures) fail(label, error);
  if (skipped.length) out.warn(`Skipped:\n${skipped.map(line => `  ${line}`).join("\n")}`);
  if (!pending.length) {
    if (updating && !interactive && !failures.length) out.write("No updates to apply.");
    out.outro(updating ? "Done!" : "Check complete.");
    return;
  }
  let chosen = pending;
  if (promptSelect) {
    chosen = await multiselect({
      message: pending.some(({ item, scope }) => item.kind === "packages" && scope.label === "Project")
        ? "Select updates to apply (local Pi updates trust project files via --approve)"
        : "Select updates to apply",
      options: pending.map(entry => ({
        value: entry,
        label: targets.length > 1 ? `[${entry.scope.label}] ${entry.label}` : entry.label,
        hint: entry.hint,
      })),
      initialValues: explicit ? pending : pending.filter(entry => entry.item.kind !== "prompts"),
      required: false,
    });
    if (isCancel(chosen)) return out.cancel("Cancelled.");
    if (!chosen.length) {
      out.outro("No updates selected.");
      return;
    }
  }
  out.section();
  for (const { scope, item, state, label } of chosen) {
    const outputLabel = targets.length > 1 ? `[${scope.label}] ${label}` : label;
    try {
      out.write(`${outputLabel} — ${await update(item, scope, state)}`);
    } catch (error) {
      fail(outputLabel, error);
    }
  }
  out.outro("Restart Pi or run /reload to load updates.");
}

async function main() {
  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  const out = createOutput(interactive);
  const scopes = installationScopes();
  const command = await loadCommand(process.argv.slice(2), scopes, interactive, out);
  const { options, catalog } = command;
  if (options.help) return console.log(formatHelp(catalog.resources));
  if (options.command) return manageUpdates(command, interactive, out);
  if (!interactive && !(options.selected && options.scope && options.yes)) {
    throw new Error("Without a terminal, specify resources, --project or --global, and --yes. See --help.");
  }
  const plan = interactive ? await choose(catalog.resources, scopes, options) : options;
  if (!plan) return;
  if (!interactive) out.write(plan.scope.label + ":");

  let failed = 0;
  const { selected, remove = [], scope } = plan;
  for (const item of [...selected, ...remove]) {
    const removing = remove.includes(item);
    const label = `${item.kind}/${item.name}`;
    const progress = out.spinner(`${removing ? "Uninstalling" : "Installing"} ${label}`);
    try {
      const result = await (removing ? uninstall : install)(item, scope);
      const message = `${label} — ${result}`;
      if (progress) progress.stop(message);
      else out.write(message);
    } catch (error) {
      failed++;
      if (progress) {
        progress.error(`${label} — failed`);
        out.error(process.stderr.isTTY ? error.message : `${label} — failed: ${error.message}`);
      } else out.error(`${label} — failed: ${error.message}`);
    }
  }
  if (failed) process.exitCode = 1;
  out.outro(failed ? `${failed} failed. Review the errors above.` : "Done! Restart Pi or run /reload.");
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
