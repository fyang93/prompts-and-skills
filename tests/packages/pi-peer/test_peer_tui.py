"""Disposable Pi processes, separate workspaces, real TUI, loopback model only."""
import json
import os
import re
import select
import shutil
import socket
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
        if "private-memory" in str(message["content"]):
            message = payload["messages"][-2]
        last = message["content"]
        if "hold-busy" in str(last):
            self.server.started.set()
            self.server.resume.wait(timeout=10)
        text = "fixture-response"
        if "check-second" in str(last):
            text = "handled-second"
        if "shareable-123" in str(last):
            text = "brief-answer"
        delta, finish = {"role": "assistant", "content": text}, "stop"
        match = re.search(r"provider-call-(\w+)", str(last)) if message["role"] == "user" else None
        call = match[1] if match else None
        if message["role"] == "user" and "ordinary-final-42" in str(last) and '"reply"' in str(last):
            delta["content"] = "synthesis-result-42"
            call = None
        elif message["role"] == "user" and "问问 B 做得怎么样了" in str(last):
            self.server.calls["direct"] = dict(op="ask", name="B", text="你做得怎么样了？")
            call = "direct"
        elif message["role"] == "user" and "回复 Alice：测试已通过" in str(last):
            self.server.calls["named"] = dict(op="reply", text="测试已通过")
            call = "named"
        elif message["role"] == "user" and "请回复 ordinary-final-42" in str(last):
            self.server.calls["answer"] = dict(op="reply", text="好的，ordinary-final-42")
            call = "answer"
        if message["role"] == "user" and "model-round-trip" in str(last):
            if "Continue the task" in str(last):
                delta["content"] = "resumed-after-reply"
            else:
                # Only the receiving agent knows the question ID. No scripted forwarding by the user.
                mid = re.search(r'"id":"([a-f0-9]{16})"', str(last))[1]
                self.server.calls["respond"] = dict(op="reply", id=mid, text="verified-result")
                call = "respond"
        if "Extract one explicit user instruction" in str(payload["messages"][0]):
            call, intent = None, {}
            if last == "问问 B 做得怎么样了":
                intent = dict(op="ask", target="B", text="做得怎么样了")
            elif last == "回复 Alice：测试已通过":
                intent = dict(op="reply", target="Alice", text="测试已通过")
            elif last == "请回复 ordinary-final-42":
                intent = dict(op="reply", target="", text="ordinary-final-42")
            delta["content"] = json.dumps(intent)
        if call:
            function = dict(name="peer", arguments=json.dumps(self.server.calls[call]))
            tool = dict(index=0, id="call-" + call, type="function", function=function)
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
        self.ready = self.wait("peer-test-ready")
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
        self.started = model.started = threading.Event()
        self.resume = model.resume = threading.Event()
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

    def test_peer_name_at_launch_before_any_model_call(self):
        receiver = Terminal(self, "service", "--name", "IndependentTitle", "--peer-name", "小蓝")
        if "😎 小蓝" not in receiver.ready:
            receiver.wait("😎 小蓝")
        sender = Terminal(self, "other")
        self.assertFalse(Path(receiver.path).exists())
        sender.submit("/peer ask 小蓝 before-first-turn", "delivered")
        receiver.wait("before-first-turn")
        receiver.submit("/peer reply launch-ok", "answered")
        sender.wait("launch-ok")
        self.assertEqual(self.requests, [])
        receiver.submit("first real prompt", "fixture-response")
        self.assertNotIn("before-first-turn", str(self.requests))
        saved = [json.loads(line) for line in Path(receiver.path).read_text().splitlines()]
        self.assertEqual([e["name"] for e in saved if e["type"] == "session_info"][-1], "IndependentTitle")
        receiver.stop()
        sender.submit("/peer tell 小蓝 offline-after-save", "delivered")
        resumed = Terminal(self, "service", "--session", receiver.path)
        if "offline-after-save" not in resumed.ready:
            resumed.wait("offline-after-save")
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("小蓝",)])

    def test_peer_name_conflict_reload_and_unsaved_exit(self):
        first = Terminal(self, "one", "--peer-name", "Blue")
        second = Terminal(self, "two", "--peer-name", "blue")
        if "already taken" not in second.ready:
            second.wait("already taken")
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("Blue",)])
        first.submit("/peer name Red", "😎 Red")
        first.submit("/reload", "Reloaded keybindings")
        second.submit("/peer tell Red same-session", "delivered")
        first.wait("same-session")
        first.stop()
        second.submit("/peer tell Red stale", "Unknown local peer")
        second.submit("/peer name Red", "😎 Red")
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("Red",)])
        self.assertEqual(self.requests, [])

    def test_peer_name_on_explicit_resume_and_invalid_alias(self):
        original = Terminal(self, "work")
        original.start("Initial")
        original.stop()
        invalid = Terminal(self, "work", "--session", original.path, "--peer-name", "bad name")
        if "Use 1–32" not in invalid.ready:
            invalid.wait("Use 1–32")
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("Initial",)])
        invalid.stop()
        renamed = Terminal(self, "work", "--session", original.path, "--peer-name", "Changed")
        if "😎 Changed" not in renamed.ready:
            renamed.wait("😎 Changed")
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("Changed",)])
        self.assertEqual(len(self.requests), 1)

    def test_no_ghost_after_unsaved_session_path_reuse(self):
        path = str(self.home / "shared.jsonl")
        a = Terminal(self, "one", "--session", path, "--peer-name", "Blue")
        b = Terminal(self, "two", "--peer-name", "Other")
        a.submit("/peer ask Other ephemeral", "delivered")
        b.wait("ephemeral")
        a.stop()
        c = Terminal(self, "one", "--session", path)
        c.submit("normal", "fixture-response")
        b.submit("/peer tell Blue test", "Unknown local peer")
        b.submit("/peer reply late", "Original session unavailable")
        c.submit("/peer name Blue", "😎 Blue")
        c.submit("/peer inbox", "No messages")
        self.assertEqual(self.rows("SELECT body,state FROM mail"), [("ephemeral", "delivered")])

    def test_reload_reserves_an_unsaved_alias(self):
        delay = self.home / "delay.ts"
        delay.write_text("""
            import { writeFileSync } from "node:fs";
            export default pi => pi.on("session_shutdown", async e => {
                if (e.reason !== "reload") return;
                writeFileSync("reloading", "1");
                await new Promise(r => setTimeout(r, 1200));
            });
        """)
        a = Terminal(self, "one", "--peer-name", "Blue", "-e", str(delay))
        b = Terminal(self, "two")
        os.write(a.master, b"/reload\r")
        for _ in range(200):
            if (self.home / "one/reloading").exists():
                break
            time.sleep(.01)
        self.assertTrue((self.home / "one/reloading").exists())
        b.submit("/peer name Blue", "already taken")
        a.wait("Reloaded keybindings")
        b.submit("/peer tell Blue after-reload", "delivered")
        a.wait("after-reload")

    def test_startup_busy_retries_name_and_offline_messages(self):
        a = Terminal(self, "one", "--peer-name", "Blue")
        b = Terminal(self, "two")
        b.start("Before")
        b.stop()
        a.submit("/peer tell Before offline-locked", "delivered")
        db = sqlite3.connect(self.home / ".pi/agent/pi-peer/mail.db")
        db.execute("BEGIN IMMEDIATE")
        try:
            c = Terminal(self, "two", "--session", b.path, "--peer-name", "After")
        finally:
            db.close()
        c.wait("offline-locked")
        self.assertEqual(self.rows("SELECT name FROM contacts ORDER BY name"), [("After",), ("Blue",)])

    def test_no_second_processor_or_rolled_over_wake(self):
        a = Terminal(self, "left", "--peer-name", "Alice")
        b = Terminal(self, "right", "--peer-name", "Bob")
        b.submit("/peer allow Alice", "Allow this peer")
        b.submit("\x1b[B", "Wake once")
        os.write(b.master, b"/peer decline")
        b.wait("/peer decline")
        a.submit("/peer ask Bob first-msg", "delivered")
        b.wait("first-msg")
        b.submit("", "Question declined")
        a.submit("/peer ask Bob second-msg", "delivered")
        b.wait("second-msg")
        time.sleep(1.1)
        self.assertEqual(self.requests, [])
        b.submit("/peer decline", "Question declined")
        b.submit("/peer permit Alice", "Shareable brief")
        b.submit("shareable-123", "Cancel")
        b.submit("\x1b[B", "Auto-answers")
        os.write(b.master, b"/peer handle")
        b.wait("/peer handle")
        a.submit("/peer ask Bob third-msg", "delivered")
        b.wait("third-msg")
        b.submit("", "Give this question")
        b.submit("\x1b[B", "fixture-response")
        time.sleep(1.3)
        self.assertEqual(len(self.requests), 1)
        self.assertEqual(self.rows("SELECT state FROM mail WHERE body='third-msg'"), [("delivered",)])
        b.submit("/peer reply main-result", "answered")
        a.wait("main-result")

    def test_tab_and_unnamed_round_trip(self):
        sender, recipient = Terminal(self, "left"), Terminal(self, "right")
        sender.submit("hello", "fixture-response")
        recipient.submit("hello", "fixture-response")
        os.write(recipient.master, b"/peer na")
        recipient.wait("Set or rename")
        os.write(recipient.master, b"\t")
        recipient.wait("/peer name ")
        self.assertFalse((self.home / ".pi/agent/pi-peer/mail.db").exists())
        recipient.submit("Alice", "😎 Alice")
        os.write(sender.master, b"/peer ask al")
        sender.wait("Alice")
        os.write(sender.master, b"\t")
        sender.wait("/peer ask Alice ")
        self.assertEqual(self.rows("SELECT * FROM mail"), [])
        sender.submit("any news?", "delivered")
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("Alice",)])
        self.assertEqual(self.rows("SELECT body FROM mail"), [("any news?",)])
        sender.stop()
        row = recipient.submit("/peer inbox", "(unnamed)#")
        key = re.search(r"([a-f0-9]{16}) · \(unnamed\)#", row).group(1)
        recipient.submit("/peer reply ready", "answered")
        sender = Terminal(self, "left", "--session", sender.path)
        if "← Alice · reply" not in sender.ready:
            sender.wait("← Alice · reply")
        sender.submit("/peer read " + key, "ready")
        self.assertEqual(len(self.requests), 2)

    def test_chat_progress_clarification_and_resume_without_copying_ids(self):
        sender, recipient = Terminal(self, "origin"), Terminal(self, "service")
        sender.submit("anonymous", "fixture-response")
        recipient.start("Service")
        sender.submit("/peer ask Service refund-units", "delivered")
        sender.submit("/peer wait", "Allow")
        sender.submit("\x1b[B", "Will resume once")
        recipient.wait("refund-units")
        recipient.submit("/peer tell . investigating", "delivered")
        sender.wait("investigating")
        recipient.submit("/peer ask . which-version", "delivered")
        sender.wait("which-version")
        self.assertEqual(len(self.requests), 2)
        # Choose the newest question, not the progress note.
        sender.submit("/peer reply v2", "Reply to which message?")
        sender.submit("", "answered")
        recipient.wait("← (unnamed)#")
        self.assertEqual(self.rows("SELECT answer FROM mail WHERE body='which-version'"), [("v2",)])
        recipient.submit("/peer reply amount-in-cents", "answered")
        sender.wait("fixture-response")
        self.assertEqual(len(self.requests), 3)
        model_input = str(self.requests[-1]["messages"][-1])
        self.assertIn("amount-in-cents", model_input)
        self.assertIn("refund-units", model_input)
        self.assertNotIn("investigating", str(self.requests[-1]))
        self.assertNotIn("which-version", str(self.requests[-1]))
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("Service",)])

    def test_main_model_wake_once_or_explicit_handle(self):
        a, b = Terminal(self, "left"), Terminal(self, "right")
        a.start("Alice")
        b.start("Bob")
        b.submit("/peer allow Alice", "Allow this peer")
        b.submit("\x1b[B", "Wake once")
        a.submit("/peer tell Bob green-build", "delivered")
        b.wait("green-build")
        self.assertEqual(len(self.requests), 2)
        a.submit("/peer ask Bob check-first", "delivered")
        b.wait("fixture-response")
        self.assertIn("check-first", str(self.requests[-1]["messages"][-1]))
        self.assertNotIn("green-build", str(self.requests[-1]))
        b.submit("/peer reply done", "Reply to which message?")
        b.submit("", "answered")
        a.submit("/peer ask Bob check-second", "delivered")
        b.wait("check-second")
        self.assertEqual(len(self.requests), 3)
        b.submit("/peer handle", "Give this question")
        b.submit("\x1b[B", "handled-second")
        self.assertEqual(len(self.requests), 4)
        self.assertIn("check-second", str(self.requests[-1]["messages"][-1]))

    def test_merged_questions_allow_one_named_reply_without_id(self):
        c, a, b = Terminal(self, "carol"), Terminal(self, "alice"), Terminal(self, "bob")
        c.start("Carol")
        a.start("Alice")
        b.start("Bob")
        os.write(b.master, b"hold-busy\r")
        self.assertTrue(self.started.wait(5))
        try:
            a.submit("/peer ask Bob alice-question", "delivered")
            c.submit("/peer ask Bob carol-question", "delivered")
        finally:
            self.resume.set()
        screen = b.wait("carol-question")
        self.assertRegex(screen, r"(?s)\[peer\] 2 messages.*alice-question.*carol-question")
        b.submit("回复 Alice：测试已通过", "tool-finished-7")
        self.assertEqual(self.rows("SELECT fromName,state,answer FROM mail ORDER BY seq"),
                         [("Alice", "answered", "测试已通过"), ("Carol", "delivered", None)])

    def test_queued_reply_cannot_close_an_unseen_question(self):
        c, a, b = Terminal(self, "carol"), Terminal(self, "alice"), Terminal(self, "bob")
        c.start("Carol")
        a.start("Alice")
        b.start("Bob")
        c.submit("/peer tell Bob visible-note", "delivered")
        b.wait("visible-note")
        os.write(b.master, b"hold-busy\r")
        self.assertTrue(self.started.wait(5))
        try:
            os.write(b.master, "请回复 ordinary-final-42\r".encode())
            time.sleep(0.4)
            a.submit("/peer ask Bob unseen-question", "delivered")
        finally:
            self.resume.set()
        # The PTY may split the title and recipient across reads. Wait for the
        # action below the preview, then check both parts of the dialog.
        preview = b.wait("Send final answer (close request)")
        self.assertIn("Send this reply", preview)
        self.assertIn("Alice", preview)
        b.submit("", "tool-finished-6")
        self.assertEqual(self.rows("SELECT state,answer FROM mail ORDER BY seq"),
                         [("delivered", None), ("delivered", None)])

    def test_busy_arrivals_render_as_one_ordered_batch_and_replay_once(self):
        a, b = Terminal(self, "sender"), Terminal(self, "worker")
        a.start("Alice")
        b.start("Bob")
        os.write(b.master, b"hold-busy\r")
        self.assertTrue(self.started.wait(5))
        try:
            a.submit("/peer tell Bob batch-one", "delivered")
            a.submit("/peer ask Bob batch-two", "delivered")
            a.submit("/peer tell Bob batch-three", "delivered")
            time.sleep(1.3)
            self.assertNotIn("pi-peer.chat", Path(b.path).read_text())
        finally:
            self.resume.set()
        screen = b.wait("batch-three")
        self.assertRegex(screen, r"(?s)\[peer\] 3 messages.*batch-one.*batch-two.*batch-three")
        time.sleep(1.1)
        self.assertEqual(len(self.requests), 3)
        b.stop()
        b = Terminal(self, "worker", "--session", b.path)
        if "batch-three" not in b.ready:
            b.wait("batch-three")
        b.submit("continue", "fixture-response")
        self.assertNotIn("batch-", str(self.requests[-1]))
        transcript = Path(b.path).read_text()
        self.assertEqual(transcript.count('"customType":"pi-peer.chat"'), 1)
        self.assertNotIn("batch-", transcript)

    def test_chat_replayed_once_without_copying_text_to_session(self):
        a, b = Terminal(self, "left"), Terminal(self, "right")
        a.start("Alice")
        b.start("Bob")
        a.submit("/peer tell Bob chat-private-note", "delivered")
        self.assertIn("[peer] ← Alice · tell", b.wait("chat-private-note"))
        b.stop()
        b = Terminal(self, "right", "--session", b.path)
        if "chat-private-note" not in b.ready:
            b.wait("chat-private-note")
        b.submit("continue", "fixture-response")
        transcript = Path(b.path).read_text()
        self.assertNotIn("chat-private-note", transcript)
        self.assertNotIn("chat-private-note", str(self.requests[-1]))
        self.assertEqual(transcript.count('"customType":"pi-peer.chat"'), 1)

    def test_model_to_model_ask_reply_and_exactly_one_resume(self):
        a, b = Terminal(self, "left"), Terminal(self, "right")
        a.start("Alice")
        b.start("Bob")
        b.submit("/peer allow Alice", "Allow this peer")
        b.submit("\x1b[B", "Wake once")
        self.calls["request"] = dict(op="ask", name="Bob", text="model-round-trip")
        a.submit("provider-call-request", "Allow + resume")
        a.submit("\x1b[B\x1b[B", "tool-finished-4")
        b.wait("Send this reply")
        b.submit("\x1b[B", "tool-finished-6")
        a.wait("resumed-after-reply")
        self.assertIn("verified-result", str(self.requests[-1]["messages"][-1]))
        self.assertNotIn("private-Bob", str(self.requests[-1]))
        self.assertEqual(self.rows("SELECT state, answer FROM mail"), [("answered", "verified-result")])
        time.sleep(1.2)
        self.assertEqual(len(self.requests), 7)

    def test_name_tool_on_first_prompt(self):
        a = Terminal(self, "left")
        self.calls["name"] = dict(op="name", name="小蓝")
        dialog = a.submit("provider-call-name", "Allow")
        self.assertIn("(unnamed) → 小蓝", dialog)
        self.assertEqual(self.rows("SELECT name FROM contacts"), [])
        os.write(a.master, b"\x1b[B\r")
        a.wait("tool-finished-2")
        self.assertIn("小蓝#", str(self.requests[-1]["messages"][-1]))
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("小蓝",)])

    def test_offline_draft_and_one_shot(self):
        a, b = Terminal(self, "left"), Terminal(self, "right")
        a.start("Alice")
        b.start("Bob")
        b.stop()
        a.submit("/peer tell Bob private-note", "delivered")
        b = Terminal(self, "right", "--session", b.path)
        os.write(b.master, b"draft-text")
        if "private-note" not in b.ready:
            b.wait("private-note")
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
        a.wait("brief-answer")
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
                    self.assertIn("Send this text to the local Pi session?", dialog)
                    self.assertRegex(dialog, op + r" → Bob#[a-f0-9]{8}")
                    self.assertIn(text, dialog)
                    if key == "yes":
                        delivered.append((op, "Alicia", "Bob", text, "delivered"))
                    self.assertIn("delivered" if key == "yes" else "Cancelled.", result)
                    self.assertEqual(self.rows(mail), delivered)

        b.wait("ask-payload")
        b.submit("recipient-prompt", "fixture-response")
        self.assertIn("recipient-prompt", str(self.requests[-1]))
        self.assertNotIn("-payload", str(self.requests[-1]))

    def test_long_question_requires_reading_every_page_before_consent(self):
        a = Terminal(self, "origin", "--peer-name", "Alice")
        b = Terminal(self, "service", "--peer-name", "Bob", rows=24)
        question = " ".join("label-" + str(i) for i in range(139))
        a.submit("/peer ask Bob " + question, "delivered")
        b.wait("label-138")
        screen = b.submit("/peer handle", "Next page")
        count = int(re.search(r"Preview 1/(\d+)", screen)[1])
        self.assertGreater(count, 1)
        for i in range(2, count + 1):
            self.assertNotIn("Allow", screen)
            screen = b.submit("\x1b[B", "Allow" if i == count else f"Preview {i}/{count}")
        self.assertIn("label-138", screen)
        self.assertEqual(self.requests, [])
        b.submit("\x1b[B", "fixture-response")
        self.assertEqual(len(self.requests), 1)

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

    def test_ordinary_dialogue_without_prompts_or_other_extensions(self):
        a = Terminal(self, "origin")
        b = Terminal(self, "service", "--peer-name", "B")
        a.submit("private-before", "fixture-response")
        a.submit("问问 B 做得怎么样了", "tool-finished-4")
        b.wait("做得怎么样了")
        self.assertEqual(len(self.requests), 4)
        self.assertEqual(self.rows("SELECT body FROM mail WHERE kind='ask'"), [("做得怎么样了",)])
        self.assertNotIn("private-before", str(self.requests[2]))
        self.assertFalse(self.requests[2].get("tools"))
        b.submit("/peer tell . unrelated-progress", "delivered")
        a.wait("unrelated-progress")
        a.submit("/peer tell B old-notice", "delivered")
        b.wait("old-notice")
        a.submit("private-after", "fixture-response")
        # B's first tool completion and A's synthesis can arrive in either order.
        b.submit("请回复 ordinary-final-42", "tool-finished-")
        screen = a.wait("synthesis-result-42")
        self.assertNotIn("Answer · B", screen)
        time.sleep(1.2)
        self.assertEqual(len(self.requests), 9)
        by_role = {r["messages"][-1]["role"]: r for r in self.requests[-2:]}
        self.assertEqual(by_role["tool"]["messages"][-1]["tool_call_id"], "call-answer")
        final = by_role["user"]
        self.assertFalse(final.get("tools"))
        self.assertEqual(len(final["messages"]), 2)
        self.assertNotIn("private-", str(final))
        self.assertNotIn("unrelated-progress", str(final))
        self.assertEqual(json.loads(final["messages"][-1]["content"]),
                         dict(request="问问 B 做得怎么样了", peer="B", question="做得怎么样了", reply="ordinary-final-42"))
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("B",)])
        a.submit("continue ordinary work", "fixture-response")
        self.assertNotIn("ordinary-final-42", str(self.requests[-1]))
        self.assertNotIn("synthesis-result-42", str(self.requests[-1]))

    def test_extra_context_does_not_replace_the_user_or_authorize_a_negative(self):
        plugin = self.home / "memory.ts"
        plugin.write_text('export default pi => pi.on("before_agent_start", () => ({ message: '
                          '{ customType: "memory", content: "private-memory", display: false } }));')
        a = Terminal(self, "origin", "-e", str(plugin))
        b = Terminal(self, "service", "--peer-name", "B")
        a.submit("问问 B 做得怎么样了", "tool-finished-3")
        b.wait("做得怎么样了")
        self.assertNotIn("private-memory", str(self.requests[1]))
        self.calls["negative"] = dict(op="tell", name="B", text="secret")
        a.submit("别把 secret 告诉 B provider-call-negative", "Send this text")
        a.submit("", "tool-finished-6")
        self.assertEqual(self.rows("SELECT body FROM mail"), [("做得怎么样了",)])

    def test_lark_worker_peer_access_matches_entry_support(self):
        local = Terminal(self, "local")
        local.start("Alice")
        server = self.enterContext(socket.socket(socket.AF_UNIX))
        path = str(self.home / "lark.sock")
        server.bind(path)
        server.listen()
        server.settimeout(10)
        lark = ROOT / "packages/pi-lark"
        version = json.loads((lark / "package.json").read_text())["version"]
        # pi-lark and pi-peer ship independently. Exercise the actual launch
        # contract for the version pinned by the parent repository.
        managed = tuple(map(int, version.split(".")[:2])) >= (0, 6)
        self.env.update(PI_LARK_WORKER="1", PI_LARK_SOCKET=path, PI_LARK_TOKEN="test", PI_LARK_RUN_ID="run")
        if managed:
            self.env.update(PI_SESSION_ENTRY="managed", PI_LARK_ADMIN_DM="1")
        remote = Terminal(self, "remote", "-e", str(lark / "src/worker-extension.ts"))
        sock = self.enterContext(server.accept()[0])
        sock.settimeout(8)
        stream = self.enterContext(sock.makefile("rb"))

        def send(**fields):
            sock.sendall((json.dumps(fields) + "\n").encode())

        def receive(kind):
            while True:
                row = json.loads(stream.readline())
                if row["type"] == kind:
                    return row
                self.assertNotEqual(row["type"], "done", row)

        self.assertEqual(receive("hello")["token"], "test")
        receive("ready")

        if not managed:
            # A legacy worker must not fall back to trusted terminal access.
            self.calls["legacy"] = dict(op="tell", name="Alice", text="must-not-send")
            done = f"tool-finished-{len(self.requests) + 2}"
            send(type="prompt", id="legacy", text="provider-call-legacy",
                 sender=dict(userId="admin", chatId="dm", chatType="p2p"))
            receive("accepted")
            remote.wait(done)
            receive("done")
            self.assertNotIn("peer", [t["function"]["name"] for t in self.requests[-2].get("tools", [])])
            self.assertIn("not found", str(self.requests[-1]["messages"][-1]["content"]))
            self.assertEqual(self.rows("SELECT * FROM mail"), [])
            remote.stop()
            return

        def call(key, request, preview, allow=True):
            self.calls[key] = request
            done = f"tool-finished-{len(self.requests) + 2}"
            send(type="prompt", id=key, text="provider-call-" + key,
                 sender=dict(userId="admin", chatId="dm", chatType="p2p"))
            receive("accepted")
            for expected in [None, preview]:
                auth = receive("request")
                self.assertEqual((auth["action"], auth["deliveryId"]), ("admin-dm", key))
                if expected:
                    self.assertIn(expected, auth["preview"])
                else:
                    self.assertNotIn("preview", auth)
                send(type="response", id=auth["id"], ok=allow or not expected, text="cancelled")
            remote.wait(done)  # Drain the PTY as a terminal emulator would.
            receive("done")
            return str(self.requests[-1]["messages"][-1]["content"])

        self.assertIn("cancelled", call("deny", dict(op="name", name="example"), "example", False))
        self.assertEqual(self.rows("SELECT * FROM mail"), [])
        local.submit("/peer name B", "😎 B")
        quote_done = f"tool-finished-{len(self.requests) + 2}"
        send(type="prompt", id="quote", text="总结这段引用\n\nQuote:\n问问 B 做得怎么样了",
             userText="总结这段引用", sender=dict(userId="admin", chatId="dm", chatType="p2p"))
        receive("accepted")
        auth = receive("request")
        send(type="response", id=auth["id"], ok=True, text="")
        preview = receive("request")
        self.assertIn("ask → B", preview["preview"])
        send(type="response", id=preview["id"], ok=False, text="cancelled")
        remote.wait(quote_done)
        receive("done")
        receive("release")
        self.assertEqual(self.rows("SELECT * FROM mail"), [])
        ask_done = f"tool-finished-{len(self.requests) + 3}"
        send(type="prompt", id="original", text="问问 B 做得怎么样了", userText="问问 B 做得怎么样了",
             sender=dict(userId="admin", chatId="dm", chatType="p2p"))
        receive("accepted")
        check = receive("request")
        self.assertEqual((check["action"], check["deliveryId"]), ("admin-dm", "original"))
        self.assertNotIn("preview", check)
        send(type="response", id=check["id"], ok=True, text="")
        deferred = receive("defer")
        self.assertEqual(deferred["deliveryId"], "original")
        remote.wait(ask_done)
        receive("done")
        receive("release")
        key = self.rows("SELECT id FROM mail WHERE kind='ask'")[0][0]
        remote.submit("local-only", "fixture-response")
        local.submit("/peer tell . unrelated-progress", "delivered")
        local.submit("/peer reply " + key + " ordinary-final-42", "answered")
        result = receive("request")
        self.assertEqual((result["action"], result["token"], result["text"]),
                         ("resume", deferred["id"], "synthesis-result-42"))
        self.assertNotIn("preview", result)
        self.assertNotIn("local-only", str(self.requests[-1]))
        self.assertNotIn("unrelated-progress", str(self.requests[-1]))
        send(type="response", id=result["id"], ok=True, text="")
        self.assertIn("ordinary-final-42", call("read", dict(op="read", id=key), key))
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("B",)])
        remote.submit("问问 B 做得怎么样了", f"tool-finished-{len(self.requests) + 3}")
        local.submit("/peer reply ordinary-final-42", "answered")
        remote.wait("synthesis-result-42")
        remote.submit("/peer revoke", "pending wake-ups off")
        self.assertFalse(select.select([sock], [], [], 0.3)[0])
        remote.stop()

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
        a.submit("/peer ask Bob private-mail", "delivered")
        result = a.submit("/peer sent", "Alice#")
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
