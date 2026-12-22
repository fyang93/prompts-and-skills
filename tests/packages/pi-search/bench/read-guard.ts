// Limit the two shared local tools to this run's own spill files.
import { realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";
export default function (pi) {
  const paths = ["scratch", "pi-web-search-lite/spill"].map((p) => join(process.cwd(), p) + sep);
  pi.on("tool_call", (e) => {
    if (e.toolName !== "read" && e.toolName !== "grep") return;
    try {
      const path = realpathSync(e.input.path);
      if (paths.some((prefix) => path.startsWith(prefix)) && statSync(path).isFile()) return;
    } catch {}
    return { block: true, reason: "Only files returned by the retrieval tools are readable." };
  });
}
