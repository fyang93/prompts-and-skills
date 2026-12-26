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

    def test_cancel_during_ack_lookup_does_not_admit_a_tick(self):
        subprocess.run(["node", "--no-warnings", "--input-type=module", "-e", """
            import fs from "node:fs/promises";
            import { syncBuiltinESMExports } from "node:module";
            import assert from "node:assert/strict";
            import { sessionQueue } from "./extensions/queue.ts";
            const dir = process.env.XDG_CACHE_HOME + "/pi-wake/jobs/shared";
            const id = "1234567890abcdef", path = dir + "/" + id + ".json";
            await fs.mkdir(dir, {recursive:true});
            await fs.writeFile(path, JSON.stringify({id, label:"repeat", interval:1000, due:1}));
            const read = fs.readFile;
            let cancelled = false;
            fs.readFile = async (file, ...args) => {
                if (file === path + ".ack") {
                    await fs.unlink(path);
                    cancelled = true;
                }
                return read(file, ...args);
            };
            syncBuiltinESMExports();
            const {timers} = await sessionQueue("shared").readQueue();
            assert.ok(cancelled);
            assert.deepEqual(timers, []);
        """], cwd=WAKE, env=self.env, check=True)

    def test_tui_abort_merges_backlog_without_restarting_or_silencing_future_events(self):
        subprocess.run(["node", "--no-warnings", "--input-type=module", "-e", """
            import { writeFileSync, readdirSync, mkdirSync } from "node:fs";
            import assert from "node:assert/strict";
            import wake from "./extensions/index.ts";

            const inbox = process.env.XDG_CACHE_HOME + "/pi-wake/inbox/session";
            mkdirSync(inbox, {recursive:true});
            const emit = name => writeFileSync(inbox + "/" + name + ".json",
                JSON.stringify({source:name, kind:"exit_0", time:1, count:1}));
            const entries = [], turns = [], handlers = {};
            let poll;
            globalThis.setInterval = fn => { poll = fn; return { unref() {} }; };
            const ctx = {
                mode:"tui", isIdle:()=>true, hasPendingMessages:()=>false,
                ui:{getEditorText:()=>"", setStatus() {}},
                sessionManager:{getSessionId:()=>"session", getEntries:()=>entries},
            };
            wake({
                registerCommand() {},
                on(name, fn) { handlers[name] = fn; },
                sendMessage(message, {triggerTurn}) {
                    entries.push({type:"custom_message", timestamp:new Date().toISOString(), ...message});
                    if (triggerTurn) {
                        turns.push(message);
                        handlers.message_end({message:{role:"custom", ...message}});
                    }
                },
            });
            const start = () => handlers.session_start({}, ctx);
            const stop = () => handlers.session_shutdown();
            const abort = () => handlers.agent_settled({aborted:true}, ctx);
            const notices = () => entries.filter(e => e.customType === "wake" && e.display);
            start();
            emit("first");
            await poll();
            assert.equal(turns.length, 1);
            for (let i = 0; i < 55; i++) emit("queued_" + i);
            await abort();
            assert.equal(notices().length, 1);
            assert.equal(notices()[0].details.keys.length, 56);
            assert.equal(turns[0].details.keys.length, 1);
            assert.match(notices()[0].content, /first/);
            assert.match(notices()[0].content, /queued_54/);
            assert.deepEqual(readdirSync(inbox), []);

            // After a crash between journaling and acknowledgement, a notice-only
            // event must not wake the agent or produce a second notice.
            stop();
            emit("queued_3");
            start();
            await poll();
            assert.deepEqual(readdirSync(inbox), []);
            assert.equal(notices().length, 1);
            assert.equal(turns.length, 1);

            // An ordinary interrupted turn has no pi-wake input of its own.
            const jobs = process.env.XDG_CACHE_HOME + "/pi-wake/jobs/session";
            mkdirSync(jobs, {recursive:true});
            function timer(n, label, offset, interval = 0) {
                const id = String(n).padStart(16, "0");
                const path = jobs + "/" + id + ".json";
                writeFileSync(path, JSON.stringify({id, label, due:Date.now()+offset, interval}));
                return id + ".json";
            }
            timer(1, "once", -1000);
            const repeating = timer(2, "repeat", -1000, 60000);
            const future = timer(3, "later", 120000);
            emit("waiting");
            await abort();
            await poll();
            assert.equal(turns.length, 1);
            assert.equal(notices().length, 2);
            assert.match(notices()[1].content, /waiting/);
            assert.match(notices()[1].content, /timer once/);
            assert.match(notices()[1].content, /timer repeat/);
            assert.doesNotMatch(notices()[1].content, /timer later/);
            assert.deepEqual(readdirSync(jobs).sort(), [repeating, repeating + ".ack", future]);
            await abort();
            assert.equal(notices().length, 2);
            emit("fresh");
            await poll();
            assert.equal(turns.length, 2);
            assert.match(turns[1].content, /fresh/);
            assert.doesNotMatch(turns[1].content, /waiting/);
            await abort();
            const now = Date.now();
            Date.now = () => now + 61000;
            await poll();
            assert.equal(turns.length, 3);
            assert.match(turns[2].content, /timer repeat/);
            assert.doesNotMatch(turns[2].content, /timer once|timer later/);
            stop();
        """], cwd=WAKE, env=self.env, timeout=10, check=True)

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
