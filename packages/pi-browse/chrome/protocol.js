// Shared by the Pi schema and service worker. Keep Chrome and Node APIs out
// of this module: the isolated page receives only validated commands.
/** @satisfies {Record<string, {kind: "list"|"open"|"inspect"|"write"|"wait"|"log",
 * requires: ("tab"|"ref"|"match"|"value")[]}>} */
export const operations = {
  tabs:  { kind: "list",    requires: [] },
  open:  { kind: "open",    requires: ["value"] },
  see:   { kind: "inspect", requires: ["tab"] },
  fill:  { kind: "write",   requires: ["tab", "ref", "value"] },
  click: { kind: "write",   requires: ["tab", "ref"] },
  press: { kind: "write",   requires: ["tab", "ref", "value"] },
  wait:  { kind: "wait",    requires: ["tab", "match"] },
  net:   { kind: "log",     requires: ["tab"] },
};

/** @typedef {{op: keyof typeof operations, session: string, tab?: string, ref?: string,
 * value?: string, match?: string, offset?: number, limit?: number, active?: boolean}} Command */

/** @param {Command} cmd */
export function validate(cmd) {
  if (!cmd?.session) throw Error("Missing Pi session.");
  if (!Object.hasOwn(operations, cmd.op)) throw Error("Unknown browse operation.");
  if (cmd.active !== undefined && (cmd.op !== "open" || typeof cmd.active !== "boolean"))
    throw Error("active is a boolean for open only.");
  const rule = operations[cmd.op];
  for (const key of rule.requires) {
    const value = cmd[key];
    if (typeof value !== "string" || (!value && !(cmd.op === "fill" && key === "value")))
      throw Error(`${cmd.op} requires ${key}.`);
  }
  return rule.kind;
}
