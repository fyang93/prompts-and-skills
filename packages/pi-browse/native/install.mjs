import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { name, origin } from "./identity.mjs";
import { privateDir } from "./paths.mjs";

function userDataDir() {
  const env = process.env;
  if (env.PI_BROWSE_USER_DATA_DIR) return env.PI_BROWSE_USER_DATA_DIR;
  if (process.platform === "darwin") return join(homedir(), "Library/Application Support/Google/Chrome");
  if (process.platform !== "linux") throw Error("pi-browse supports Chrome on Linux and macOS");
  // A temporary HOME may still inherit the real desktop's XDG_CONFIG_HOME.
  const config = env.CHROME_CONFIG_HOME || env.XDG_CONFIG_HOME;
  const root = config?.startsWith(homedir() + "/") ? config : join(homedir(), ".config");
  return join(root, "google-chrome");
}

/**
 * @param {string} path
 * @param {string} contents
 * @param {number} mode
 */
function install(path, contents, mode) {
  const tmp = path + "." + randomUUID();
  writeFileSync(tmp, contents, { mode, flag: "wx" });
  renameSync(tmp, path);
}

const profile = userDataDir();
if (!isAbsolute(profile)) throw Error("Chrome user data directory must be absolute");
const dir = privateDir(true);
const launcher = join(dir, "host");
// Chrome launched from the desktop need not have Node (e.g. fnm) on PATH.
/** @param {string} value */
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
install(launcher, `#!/bin/sh
export PI_BROWSE_DIR=${quote(dir)}
exec ${quote(process.execPath)} ${quote(join(import.meta.dirname, "host.mjs"))} "$@"
`, 0o700);

const hosts = join(profile, "NativeMessagingHosts");
mkdirSync(hosts, { recursive: true, mode: 0o700 });
const manifest = join(hosts, name + ".json");
install(manifest, JSON.stringify({
  name,
  description: "Pi Browse local bridge",
  path: launcher,
  type: "stdio",
  allowed_origins: [origin],
}, null, 2) + "\n", 0o600);

console.log(`Installed ${manifest} for ${origin}\nLoad unpacked: ${join(import.meta.dirname, "../chrome")}`);
