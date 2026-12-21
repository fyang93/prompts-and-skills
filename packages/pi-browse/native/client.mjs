import { once } from "node:events";
import { lstatSync, readdirSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { frame, frames, isObject, replyLimit, requestLimit, timeout } from "./frames.mjs";
import { privateDir } from "./paths.mjs";

/** @import { Socket } from "node:net" */

// Each Chrome host publishes a unique socket. Never choose between profiles,
// and never send anything until discovery is complete.
/** @param {AbortSignal} signal */
async function findHost(signal) {
  /** @type {Socket | undefined} */
  let host;
  try {
    const dir = privateDir();
    for (const file of readdirSync(dir)) {
      if (!/^[a-f0-9]{12}\.sock$/.test(file)) continue;
      const path = join(dir, file);
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (!stat) continue;
      if (!stat.isSocket() || stat.uid !== process.getuid?.() || stat.mode & 0o077) {
        throw Error("Unsafe pi-browse socket: " + path);
      }
      const socket = createConnection({ path, signal });
      // A candidate can disconnect while we're still checking other hosts.
      socket.on("error", () => {});
      try {
        await once(socket, "connect");
      } catch (error) {
        socket.destroy();
        if (!isObject(error)) throw error;
        if (error.code === "ENOENT") continue;
        if (error.code !== "ECONNREFUSED") throw error;
        // Published only after listen(), never reused, even after SIGKILL.
        rmSync(path, { force: true });
        continue;
      }
      if (host) {
        socket.destroy();
        throw Error("Multiple pi-browse profiles connected; enable the extension in just one");
      }
      host = socket;
    }
    return host;
  } catch (error) {
    host?.destroy();
    if (isObject(error) && error.code === "ENOENT") return;
    throw error;
  }
}

/**
 * @param {unknown} payload JSON value
 * @param {AbortSignal} [signal]
 * @returns {Promise<unknown>}
 */
export async function request(payload, signal) {
  signal?.throwIfAborted();
  const deadline = Date.now() + timeout;
  const timer = AbortSignal.timeout(timeout);
  const stop = signal ? AbortSignal.any([signal, timer]) : timer;
  const data = frame({ payload, deadline }, requestLimit - 64);
  /** @type {Socket | undefined} */
  let socket;
  try {
    socket = await findHost(stop);
    stop.throwIfAborted();
    if (!socket) throw Error("Chrome not connected. Run node native/install.mjs and enable Pi Browse in Chrome.");
    socket.write(data);
    for await (const reply of frames(socket, replyLimit)) {
      stop.throwIfAborted();
      if (isObject(reply)) {
        if (typeof reply.error === "string") throw Error(reply.error);
        if (Object.hasOwn(reply, "value")) return reply.value;
      }
      throw Error("Invalid Chrome reply");
    }
    throw Error("Chrome disconnected; check the page before repeating the action");
  } catch (error) {
    if (timer.aborted) throw Error("Chrome request timed out; check the page before repeating the action");
    signal?.throwIfAborted();
    throw error;
  } finally {
    socket?.destroy();
  }
}
