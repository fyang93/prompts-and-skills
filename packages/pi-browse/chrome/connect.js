const host = "dev.pi_browse";
const alarm = "pi-browse-reconnect";

/** @param {(cmd: import("./protocol.js").Command) => Promise<string>} handle */
export function connect(handle) {
  /** @type {chrome.runtime.Port | undefined} */
  let current;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let retry;
  let delay = 250;

  function reconnect() {
    current = undefined;
    clearTimeout(retry);
    retry = setTimeout(open, delay);
    delay = Math.min(delay * 2, 30_000);
  }

  function open() {
    if (current) return;
    clearTimeout(retry);
    let port;
    try {
      port = chrome.runtime.connectNative(host);
    } catch {
      reconnect();
      return;
    }
    current = port;
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (port === current) reconnect();
    });
    port.onMessage.addListener(async message => {
      if (port !== current) return;
      if (message.ready) {
        delay = 250;
        return;
      }
      const { id, deadline, payload } = message;
      if (!Number.isSafeInteger(id) || !(deadline > Date.now())) return;
      // Never use a replacement port for an old call, even if IDs match.
      try {
        const value = await handle(payload);
        if (port !== current) return;
        if (value === undefined) throw Error("Chrome handler must return a JSON value");
        const reply = { id, value };
        if (new TextEncoder().encode(JSON.stringify(reply)).length > 16 * 1024 * 1024) {
          throw Error("Chrome reply exceeds 16 MiB");
        }
        port.postMessage(reply);
      } catch (error) {
        if (port !== current) return;
        try {
          port.postMessage({ id, error: String(error instanceof Error ? error.message : error).slice(0, 8192) });
        } catch {
          port.disconnect();
          reconnect();
        }
      }
    });
  }

  // connectNative keeps MV3 alive while connected. A timer alone cannot
  // wake a suspended worker if the host was unavailable at startup.
  chrome.runtime.onStartup.addListener(open);
  chrome.runtime.onInstalled.addListener(open);
  chrome.alarms.onAlarm.addListener(({ name }) => {
    if (name === alarm) open();
  });
  chrome.alarms.create(alarm, { periodInMinutes: 1 });
  open();
}
