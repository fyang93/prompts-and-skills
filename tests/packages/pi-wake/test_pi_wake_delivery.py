"""Real Pi RPC, a loopback model and disposable persisted sessions. No provider keys."""
import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

WAKE = Path(__file__).resolve().parents[3] / "packages/pi-wake"


class Model(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        last = json.loads(self.rfile.read(int(self.headers["Content-Length"])))["messages"][-1]
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        delta, finish = {"role": "assistant", "content": "ok"}, "stop"
        if "Background events" in str(last):
            call = {"name": "bash", "arguments": json.dumps({"command": "echo ran >> actions"})}
            delta = {"role": "assistant", "tool_calls": [
                {"index": 0, "id": "call_run", "type": "function", "function": call}]}
            finish = "tool_calls"
        for data, reason in [(delta, None), ({}, finish)]:
            chunk = {"id": "chatcmpl-1", "object": "chat.completion.chunk", "created": 1, "model": "test",
                     "choices": [{"index": 0, "delta": data, "finish_reason": reason}]}
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")


@unittest.skipUnless(shutil.which("pi"), "requires Pi")
class WakeDeliveryTests(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.env = dict(PATH=os.environ["PATH"], HOME=str(self.home), PI_OFFLINE="1",
                        XDG_CACHE_HOME=str(self.home / "cache"))
        model = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Model))
        threading.Thread(target=model.serve_forever, daemon=True).start()
        self.addCleanup(model.shutdown)
        agent = self.home / ".pi/agent"
        agent.mkdir(parents=True)
        provider = {"baseUrl": f"http://127.0.0.1:{model.server_port}/v1", "api": "openai-completions",
                    "apiKey": "test", "models": [{"id": "test"}]}
        (agent / "models.json").write_text(json.dumps({"providers": {"mock": provider}}))
        (self.home / "gate.ts").write_text("""
            import { existsSync, writeFileSync } from "node:fs";
            import { setTimeout as sleep } from "node:timers/promises";
            export default pi => {
                pi.on("session_start", (_, ctx) => writeFileSync("session", ctx.sessionManager.getSessionId()));
                pi.on(process.env.GATE, async () => {
                    writeFileSync("waiting", "");
                    while (!existsSync("release")) await sleep(25);
                });
            };
        """)

    def wait_for(self, predicate):
        deadline = time.monotonic() + 12
        while not predicate():
            if self.pi.poll() is not None or time.monotonic() >= deadline:
                self.fail((self.home / "rpc").read_text()[-1500:])
            time.sleep(0.05)

    def start(self, gate, *args):
        session = self.home / "session"
        session.unlink(missing_ok=True)
        log = self.enterContext((self.home / "rpc").open("w"))
        cmd = ["pi", "--mode", "rpc", "--offline", "--approve", "--no-mcp", "--model", "mock/test",
               "-e", str(WAKE / "extensions/index.ts"), "-e", "./gate.ts", *args]
        self.pi = self.enterContext(subprocess.Popen(cmd, cwd=self.home, env=dict(self.env, GATE=gate),
                                                     stdin=subprocess.PIPE, stdout=log, stderr=log))
        self.addCleanup(self.pi.kill)
        self.wait_for(lambda: session.exists() and session.stat().st_size)
        self.session = session.read_text()

    def emit(self):
        event = subprocess.check_output([str(WAKE / "skills/pi-wake/scripts/pi-wake"), "emit", "--source", "build"],
                                        env=dict(self.env, PI_WAKE_SESSION_ID=self.session), timeout=5)
        return self.home / "cache/pi-wake/inbox" / self.session / (json.loads(event)["id"] + ".json")

    def messages(self):
        path, = (self.home / ".pi/agent/sessions").rglob("*.jsonl")
        return [entry["customType"] for entry in map(json.loads, path.read_text().splitlines())
                if entry["type"] == "custom_message"]

    def interrupted(self, gate):
        self.start(gate)
        receipt = self.emit()
        self.wait_for((self.home / "waiting").exists)
        self.assertEqual((self.home / "actions").read_text(), "ran\n")
        self.assertTrue(receipt.exists())
        self.pi.kill()
        self.pi.wait()
        (self.home / "release").touch()
        self.start("tool_result", "--continue")
        self.assertEqual(self.session, receipt.parent.name)
        self.wait_for(lambda: not receipt.exists())
        self.assertEqual((self.home / "actions").read_text(), "ran\n")

    @unittest.skipUnless(os.name == "posix", "POSIX background monitor")
    def test_detached_command_wakes_once_after_completion(self):
        self.start("agent_before_settle")
        cli = WAKE / "skills/pi-wake/scripts/pi-wake"
        result = subprocess.check_output([str(cli), "watch", "--background", "--label", "job",
                                          "--", "sh", "-c", "exit 9"],
                                         env=dict(self.env, PI_WAKE_SESSION_ID=self.session), timeout=5)
        task = json.loads(result)
        self.assertEqual(task["status"], "started")
        self.wait_for((self.home / "waiting").exists)
        event, = (self.home / "cache/pi-wake/inbox" / self.session).glob("*.json")
        self.assertEqual(event.stem, task["id"])
        self.assertEqual(json.loads(event.read_text())["kind"], "exit_9")
        (self.home / "release").touch()
        self.wait_for(lambda: not event.exists())
        self.assertEqual(self.messages(), ["pi-wake"])
        self.assertEqual((self.home / "actions").read_text(), "ran\n")

    def test_kill_after_answer_only_retries_ack(self):
        self.interrupted("agent_before_settle")
        self.assertEqual(self.messages(), ["pi-wake"])

    def test_kill_after_tool_before_settle(self):
        self.interrupted("tool_result")
        self.assertEqual(self.messages(), ["pi-wake", "wake"])
        fresh = self.emit()
        self.wait_for(lambda: not fresh.exists())
        self.assertEqual((self.home / "actions").read_text(), "ran\nran\n")

    def defer(self):
        self.start("agent_settled")
        self.pi.stdin.write(b'{"type":"prompt","message":"start"}\n')
        self.pi.stdin.flush()
        self.wait_for((self.home / "waiting").exists)
        return self.emit()

    def test_kill_before_input_keeps_event(self):
        receipt = self.defer()
        time.sleep(1.5)
        self.pi.kill()
        self.pi.wait()
        self.assertTrue(receipt.exists())
        self.assertEqual(self.messages(), [])
        (self.home / "release").touch()
        self.start("agent_settled", "--continue")
        self.wait_for(lambda: not receipt.exists())
        self.assertEqual((self.home / "actions").read_text(), "ran\n")
        self.assertEqual(self.messages(), ["pi-wake"])

    def test_idle_during_deferred_start_is_not_rejection(self):
        receipt = self.defer()
        # Pi reports idle here but defers triggerTurn until all settled handlers return.
        time.sleep(7)
        self.assertTrue(receipt.exists())
        self.assertEqual(self.messages(), [])
        (self.home / "release").touch()
        self.wait_for(lambda: not receipt.exists())
        self.assertEqual(self.messages(), ["pi-wake"])
        self.assertEqual((self.home / "actions").read_text(), "ran\n")
