"""Disposable Pi processes, separate workspaces, real TUI, loopback model only."""
import json
import os
import re
import select
import shutil
import sqlite3
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PEER = ROOT / "packages/pi-peer/extensions/index.ts"


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.requests.append(payload)
        message = payload["messages"][-1]
        last = message["content"]
        text = "fixture-response"
        if "shareable-123" in str(last):
            text = "brief-answer"
        delta, finish = {"role": "assistant", "content": text}, "stop"
        call = re.search(r"provider-call-(\w+)", str(last)) if message["role"] == "user" else None
        if call:
            function = dict(name="peer", arguments=json.dumps(self.server.calls[call[1]]))
            tool = dict(index=0, id="call-" + call[1], type="function", function=function)
            delta, finish = {"role": "assistant", "tool_calls": [tool]}, "tool_calls"
        elif message["role"] == "tool":
            # Unique per request, so waiting for it cannot match an earlier redraw.
            delta["content"] = f"tool-finished-{len(self.server.requests)}"
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for delta, reason in [(delta, None), ({}, finish)]:
            chunk = dict(id="chatcmpl-1", object="chat.completion.chunk", created=1, model="test",
                         choices=[dict(index=0, delta=delta, finish_reason=reason)])
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")


class Terminal:
    def __init__(self, case, workspace, *args, rows=48):
        import termios
        self.master, slave = os.openpty()
        case.addCleanup(os.close, self.master)
        case.addCleanup(os.close, slave)
        termios.tcsetwinsize(slave, (rows, 140))
        cwd = case.home / workspace
        cwd.mkdir(exist_ok=True)
        cmd = ["pi", "--offline", "--approve", "--no-mcp", "--model", "mock/test", "--tui-mode", "fullscreen",
               "-e", str(PEER), "-e", str(case.home / "observe.ts"), *args]
        self.pi = case.enterContext(subprocess.Popen(cmd, cwd=cwd, env=case.env, stdin=slave, stdout=slave, stderr=slave))
        case.addCleanup(self.pi.kill)
        self.wait("peer-test-ready")
        self.path = (cwd / "identity").read_text()

    def wait(self, expected):
        output = b""
        deadline = time.monotonic() + 12
        while self.pi.poll() is None and time.monotonic() < deadline:
            if select.select([self.master], [], [], 0.2)[0]:
                output += os.read(self.master, 65536)
                plain = re.sub(r"\x1b\[[0-9;?]*[a-zA-Z]", "", output.decode(errors="replace"))
                if expected in plain:
                    return plain
        raise AssertionError(f"Missing {expected!r}: {plain[-1200:] if output else 'no output'}")

    def submit(self, command, expected):
        os.write(self.master, (command + "\r").encode())
        return self.wait(expected)

    def start(self, name):
        self.submit("private-" + name, "fixture-response")
        self.submit("/peer name " + name, name + "#")

    def stop(self):
        self.pi.kill()
        self.pi.wait(timeout=5)


@unittest.skipUnless(os.name == "posix" and shutil.which("pi"), "requires Pi and a POSIX terminal")
class PeerTerminal(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.env = dict(PATH=os.environ["PATH"], HOME=str(self.home), XDG_CACHE_HOME=str(self.home / "cache"),
                        TERM="xterm-256color", PI_OFFLINE="1", LANG="C.UTF-8")
        model = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Provider))
        self.requests = model.requests = []
        self.calls = model.calls = {}
        threading.Thread(target=model.serve_forever, daemon=True).start()
        self.addCleanup(model.shutdown)
        agent = self.home / ".pi/agent"
        agent.mkdir(parents=True)
        provider = dict(baseUrl=f"http://127.0.0.1:{model.server_port}/v1", api="openai-completions",
                        apiKey="test", models=[dict(id="test")])
        (agent / "models.json").write_text(json.dumps({"providers": {"mock": provider}}))
        (self.home / "observe.ts").write_text("""
            import { writeFileSync } from "node:fs";
            export default pi => pi.on("session_start", (_, ctx) => {
                writeFileSync("identity", ctx.sessionManager.getSessionFile());
                ctx.ui.notify("peer-test-ready");
            });
        """)

    def test_offline_draft_and_one_shot(self):
        a, b = Terminal(self, "left"), Terminal(self, "right")
        a.start("Alice")
        b.start("Bob")
        b.stop()
        a.submit("/peer tell Bob private-note", "delivered")
        b = Terminal(self, "right", "--session", b.path)
        os.write(b.master, b"draft-text")
        b.wait("1 unread")
        self.assertEqual(len(self.requests), 2)
        b.submit("-end", "fixture-response")
        self.assertIn("draft-text-end", str(self.requests[-1]["messages"][-1]))
        self.assertNotIn("private-note", str(self.requests[-1]))
        b.submit("/peer permit Alice", "Shareable brief")
        b.submit("shareable-123", "Cancel")
        b.submit("\x1b[B", "Auto-answers")
        os.write(b.master, b"second-draft")
        b.wait("second-draft")
        a.submit("/peer ask Bob question-456", "delivered")
        time.sleep(1.3)
        self.assertEqual(len(self.requests), 3)
        b.submit("-end", "fixture-response")
        a.wait("1 unread")
        self.assertEqual(len(self.requests), 5)
        answer = self.requests[-1]
        self.assertFalse(answer.get("tools"))
        self.assertNotIn("private-", str(answer))
        self.assertEqual(len(answer["messages"]), 2)
        self.assertEqual(json.loads(answer["messages"][-1]["content"]),
                         {"brief": "shareable-123", "question": "question-456"})
        a.stop()
        a = Terminal(self, "left", "--session", a.path)
        result = a.submit("/peer sent", "answered")
        key = re.search(r"([a-f0-9]{16}) · Alice#", result).group(1)
        a.submit("/peer read " + key, "brief-answer")
        a.submit("next-prompt", "fixture-response")
        self.assertNotIn("brief-answer", str(self.requests[-1]))
        self.assertEqual(len(self.requests), 6)

    def call(self, terminal, key, choice=None, **request):
        """Have the provider call peer; answer its dialog; return (dialog, tool result)."""
        self.calls[key] = request
        before = len(self.requests)
        prompt, done = "provider-call-" + key, f"tool-finished-{before + 2}"
        dialog = terminal.submit(prompt, "Allow" if choice else done)
        if choice:
            self.assertEqual(len(self.requests), before + 1)  # Nothing continues before the user decides.
            os.write(terminal.master, choice)
            terminal.wait(done)
        self.assertEqual(len(self.requests), before + 2)
        result = self.requests[-1]["messages"][-1]
        self.assertEqual((result["role"], result["tool_call_id"]), ("tool", "call-" + key))
        return dialog, str(result["content"])

    def rows(self, query):
        database = sqlite3.connect(self.home / ".pi/agent/pi-peer/mail.db", timeout=5)
        try:
            return database.execute(query).fetchall()
        finally:
            database.close()

    def test_provider_tool_calls_need_confirmation(self):
        enter, escape, allow = b"\r", b"\x1b", b"\x1b[B\r"
        mail = "SELECT kind, fromName, toName, body, state FROM mail ORDER BY seq"
        a, b = Terminal(self, "left"), Terminal(self, "right")
        a.start("Alice")
        b.start("Bob")

        dialog, result = self.call(a, "rename0", escape, op="name", name="Mallory")
        self.assertIn("Publish this alias", dialog)
        self.assertIn("Cancelled.", result)
        self.assertEqual(self.rows("SELECT name FROM contacts ORDER BY key"), [("Alice",), ("Bob",)])
        _, result = self.call(a, "rename1", allow, op="name", name="Alicia")
        self.assertIn("Alicia#", result)
        self.assertEqual(self.rows("SELECT name FROM contacts ORDER BY key"), [("Alicia",), ("Bob",)])

        delivered = []
        for op in ["tell", "ask"]:
            text = op + "-payload"
            for key, choice in [("no", enter), ("yes", allow)]:
                with self.subTest(op=op, choice=key):
                    dialog, result = self.call(a, op + key, choice, op=op, name="Bob", text=text)
                    self.assertIn("Send this text to the named local Pi session?", dialog)
                    self.assertRegex(dialog, op + r" → Bob#[a-f0-9]{8}")
                    self.assertIn(text, dialog)
                    if key == "yes":
                        delivered.append((op, "Alicia", "Bob", text, "delivered"))
                    self.assertIn("delivered" if key == "yes" else "Cancelled.", result)
                    self.assertEqual(self.rows(mail), delivered)

        b.wait("2 unread")
        b.submit("recipient-prompt", "fixture-response")
        self.assertIn("recipient-prompt", str(self.requests[-1]))
        self.assertNotIn("-payload", str(self.requests[-1]))

    def test_oversized_approval_fails_closed(self):
        a, b = Terminal(self, "left", rows=24), Terminal(self, "right")
        a.start("Alice")
        b.start("Bob")
        mail = "SELECT body, state FROM mail"
        dialog, result = self.call(a, "short", b"\x1b[B\r", op="tell", name="Bob", text="short-payload")
        self.assertIn("short-payload", dialog)
        self.assertIn("delivered", result)
        delivered = [("short-payload", "delivered")]
        self.assertEqual(self.rows(mail), delivered)
        for key, text in [("lines30", "\n".join(f"line-{n}" for n in range(30))),
                          ("lines120", "\n".join(f"line-{n}" for n in range(120))),
                          ("wrapped", "x" * 3900)]:
            with self.subTest(key):
                # A fresh session keeps a dialog left open by one failure out of the next case.
                a.stop()
                a = Terminal(self, key, rows=24)
                a.start(key)
                output, result = self.call(a, key, op="tell", name="Bob", text=text)
                self.assertNotIn("Allow", output)
                self.assertIn("preview", result.lower())
                self.assertEqual(self.rows(mail), delivered)

    def test_provider_cannot_call_peer_in_child_sessions(self):
        a = Terminal(self, "left")
        a.start("Alice")
        (self.home / "flag.ts").write_text(
            'export default pi => pi.registerFlag("delegation-socket", { type: "string" });')
        socket = ["-e", str(self.home / "flag.ts"), "--delegation-socket", str(self.home / "unused")]
        parent = self.env
        for name, env, args in [("lark", {"PI_LARK_WORKER": "1"}, []), ("delegation", {}, socket)]:
            with self.subTest(name):
                self.env = {**parent, **env}
                child = Terminal(self, name, *args)
                _, result = self.call(child, name, op="tell", name="Alice", text="child-payload")
                self.assertIn("not found", result)
                for request in self.requests[-2:]:
                    self.assertNotIn("peer", [t["function"]["name"] for t in request.get("tools", [])])
                self.assertEqual(self.rows("SELECT * FROM mail"), [])
                child.stop()

    @unittest.skipUnless(shutil.which("script") and Path("/proc/self").exists(), "Linux script PTY")
    def test_delegation_continues_by_receipt_without_peer_registration(self):
        a, b = Terminal(self, "left"), Terminal(self, "right")
        a.start("Alice")
        b.start("Bob")
        b.stop()
        result = a.submit("/peer ask Bob private-mail", "delivered")
        key = re.search(r"([a-f0-9]{16}) · Alice#", result).group(1)
        for mode in ["baseline", "enabled"]:
            subprocess.run(["node", str(Path(__file__).with_name("delegation.mjs")), mode],
                           cwd=self.home, env=self.env, check=True, timeout=40)
            for request in self.requests[-2:]:
                self.assertNotIn("private-mail", str(request))
                self.assertFalse(any(t["function"]["name"] == "peer" for t in request.get("tools", [])))
            self.assertIn("first-step", str(self.requests[-1]["messages"]))
            self.assertIn("continue-step", str(self.requests[-1]["messages"]))
        self.assertEqual(len(self.requests), 6)
        self.assertIn("private-mail", a.submit("/peer read " + key, "private-mail"))
