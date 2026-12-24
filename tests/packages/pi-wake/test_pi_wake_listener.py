"""Drive real extension polls against a shared queue, without Pi or a model."""
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

WAKE = Path(__file__).resolve().parents[3] / "packages/pi-wake"

LISTENER = """
    import { createInterface } from "node:readline";

    const ctx = {
        mode: "rpc", isIdle: () => true, hasPendingMessages: () => false,
        sessionManager: { getSessionId: () => "shared", getEntries: () => [] },
    };
    async function start(i) {
        const { default: wake } = await import("./extensions/index.ts?instance=" + i);
        const handlers = {};
        let sent;
        wake({
            registerCommand() {},
            on(name, fn) { handlers[name] = fn; },
            sendMessage(message, options) { if (options.triggerTurn) sent = message; },
        });
        globalThis.setInterval = poll => { handlers.poll = poll; return { unref() {} }; };
        handlers.session_start({}, ctx);
        return { handlers, take() { const m = sent; sent = undefined; return m; } };
    }
    const instances = [];
    for (let i = 0; i < Number(process.argv[1]); i++) instances.push(await start(i));
    console.log("ready");
    for await (const command of createInterface({ input: process.stdin })) {
        const turns = [];
        for (const [i, instance] of instances.entries()) {
            const { handlers } = instance;
            if (command === "stop " + i) handlers.session_shutdown();
            if (command !== "poll" && command !== "settle") continue;
            await handlers.poll();
            const message = instance.take();
            if (!message) continue;
            turns.push(i);
            if (command === "settle") {
                handlers.message_end({ message: { role: "custom", ...message } });
                handlers.message_end({ message: { role: "assistant", stopReason: "stop",
                    content: [{ type: "text", text: "ok" }] } });
                await handlers.agent_settled({ aborted: false }, ctx);
            }
        }
        console.log(JSON.stringify({ turns, active: process.env.PI_WAKE_ACTIVE_SESSION }));
    }
"""


class WakeListenerTests(unittest.TestCase):
    def setUp(self):
        home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.env = dict(PATH=os.environ["PATH"], HOME=str(home), XDG_CACHE_HOME=str(home / "cache"))
        self.event = home / "cache/pi-wake/inbox/shared/channel-1.json"
        self.event.parent.mkdir(parents=True)
        self.event.write_text(json.dumps(dict(source="agent-link", kind="message", count=1, time=1)))

    def listener(self, count=1):
        proc = self.enterContext(subprocess.Popen(
            ["node", "--no-warnings", "--input-type=module", "-e", LISTENER, str(count)],
            cwd=WAKE, env=self.env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True))
        self.addCleanup(proc.kill)
        self.assertEqual(proc.stdout.readline().strip(), "ready")
        return proc

    def send(self, proc, command):
        proc.stdin.write(command + "\n")
        proc.stdin.flush()

    def result(self, proc):
        result = json.loads(proc.stdout.readline())
        self.assertEqual(result.get("active"), "shared")
        return result["turns"]

    def test_cross_process_exclusion_and_crash_takeover(self):
        workers = [self.listener(), self.listener()]
        for proc in workers:
            self.send(proc, "poll")
        turns = [self.result(proc) for proc in workers]
        self.assertCountEqual(turns, [[0], []])
        owner, standby = workers[turns.index([0])], workers[turns.index([])]
        self.send(standby, "poll")
        self.assertEqual(self.result(standby), [])
        owner.kill()
        owner.wait(timeout=5)
        self.assertTrue(self.event.is_file())
        self.send(standby, "settle")
        self.assertEqual(self.result(standby), [0])
        self.assertFalse(self.event.exists())

    def test_standby_shutdown_does_not_unlock_owner_or_block_producers(self):
        owner = self.listener(2)
        self.send(owner, "poll")
        self.assertEqual(self.result(owner), [0])
        self.send(owner, "stop 1")
        self.assertEqual(self.result(owner), [])
        second = self.event.with_name("channel-2.json")
        second.write_bytes(self.event.read_bytes())
        other = self.listener()
        self.send(other, "poll")
        self.assertEqual(self.result(other), [])
        self.assertCountEqual(self.event.parent.iterdir(), [self.event, second])

    def test_same_process_reload_takes_over_on_shutdown(self):
        proc = self.listener(2)
        self.send(proc, "poll")
        self.assertEqual(self.result(proc), [0])
        self.send(proc, "stop 0")
        self.assertEqual(self.result(proc), [])
        self.assertTrue(self.event.is_file())
        self.send(proc, "settle")
        self.assertEqual(self.result(proc), [1])
        self.assertFalse(self.event.exists())
