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
        calls = []
        def tool(name, args, key):
            function = dict(name=name, arguments=json.dumps(args))
            calls.append(dict(index=len(calls), id="call-" + key, type="function", function=function))
        match = re.search(r"provider-call-(\w+)", str(last)) if message["role"] == "user" else None
        if message["role"] == "tool":
            if message["tool_call_id"].startswith("call-send"):
                text = "finished-" + message["tool_call_id"]
            elif message["tool_call_id"] == "call-status":
                text = "status-from-main: " + ("running-42" if "running-42" in str(last) else "unknown")
            else:
                text = f"tool-finished-{len(self.server.requests)}"
        elif "[peer]" in str(last):
            raw = last if isinstance(last, str) else last[-1]["text"]
            rows = [json.loads(line) for line in raw.splitlines() if line.startswith("{")]
            if len(rows) > 1:
                if any(r["text"] == "first-1" for r in rows):
                    self.server.batch.set()
                    self.server.finish_batch.wait(timeout=12)
                for i, row in enumerate(rows):
                    if row.get("replyTo"):
                        tool("peer", dict(op="reply", id=row["replyTo"], text="for-" + row["text"]), str(i))
            elif rows[0]["kind"] == "reply":
                text = "reported-" + rows[0]["text"]
            elif rows[0]["text"] == "现在还有正在运行的任务吗？":
                tool("read", dict(path="status.txt"), "status")
            else:
                text = "reply-" + rows[0]["text"]
        elif match:
            tool("peer", self.server.calls[match[1]], match[1])
        elif "问问 main 现在还有正在运行的任务吗" in str(last):
            tool("peer", dict(op="ask", name="main", text="现在还有正在运行的任务吗？"), "direct")
        elif "问问 B 做得怎么样了" in str(last):
            tool("peer", dict(op="ask", name="B", text="做得怎么样了"), "direct")
        delta = {"role": "assistant", "tool_calls": calls} if calls else {"role": "assistant", "content": text}
        finish = "tool_calls" if calls else "stop"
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

    def send(self, case, name, text, op="ask"):
        key = "send" + str(len(case.calls))
        case.calls[key] = dict(op=op, name=name, text=text)
        self.submit("provider-call-" + key, "finished-call-" + key)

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
        self.batch = model.batch = threading.Event()
        self.finish_batch = model.finish_batch = threading.Event()
        self.addCleanup(self.finish_batch.set)
        self.addCleanup(self.resume.set)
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

    def test_automatic_anonymous_round_trip_uses_real_main_tools(self):
        a = Terminal(self, "origin")
        b = Terminal(self, "service", "--peer-name", "main")
        (self.home / "service/status.txt").write_text("running-42")
        b.submit("receiver-context", "fixture-response")
        a.submit("asker-context", "fixture-response")
        output = a.submit("问问 main 现在还有正在运行的任务吗？", "reported-status-from-main: running-42")
        self.assertIn("[peer] → main · ask", output)
        self.assertIn("[peer] ← main · reply", output)
        self.assertNotIn("Report to the local user", output)
        self.assertNotIn('"thread":', output)
        time.sleep(1.2)
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("main",)])
        self.assertEqual(self.rows("SELECT fromName,state,answer FROM mail"),
                         [("(unnamed)", "answered", "status-from-main: running-42")])
        self.assertEqual(len(self.requests), 7)
        for request in self.requests:
            self.assertTrue(request.get("tools"))
        self.assertIn("receiver-context", str(self.requests[4]))
        self.assertNotIn("asker-context", str(self.requests[4]))
        self.assertIn("asker-context", str(self.requests[-1]))
        self.assertNotIn("receiver-context", str(self.requests[-1]))
        self.assertIn("running-42", str(self.requests[5]["messages"][-1]))
        self.assertEqual(self.requests[5]["messages"][-1]["role"], "tool")

    def test_replay_uses_recorded_recipient_without_resending(self):
        a = Terminal(self, "origin")
        b = Terminal(self, "service", "--peer-name", "main")
        os.write(b.master, b"draft")
        b.wait("draft")
        a.send(self, "main", "recorded-message")
        a.stop()
        b.stop()
        resumed = Terminal(self, "origin", "--session", a.path)
        screen = resumed.ready
        if "[peer] → main · ask" not in screen:
            screen += resumed.wait("[peer] → main · ask")
        self.assertIn("recorded-message", screen)
        self.assertNotIn("delivered · thread", screen)
        self.assertEqual(len(self.requests), 2)

    def test_batches_are_single_real_inputs_and_separate_replies(self):
        a, b = Terminal(self, "one"), Terminal(self, "two")
        main = Terminal(self, "service", "--peer-name", "main")
        os.write(main.master, b"hold-busy\r")
        self.assertTrue(self.started.wait(5))
        a.send(self, "main", "first-1", "ask")
        b.send(self, "main", "first-2", "tell")
        a.send(self, "main", "first-3", "ask")
        time.sleep(1.2)
        self.assertEqual(len(self.requests), 7)
        self.resume.set()
        self.assertTrue(self.batch.wait(6))
        a.send(self, "main", "next-4", "ask")
        b.send(self, "main", "next-5", "ask")
        self.finish_batch.set()
        main.wait("next-5")
        for _ in range(100):
            if self.rows("SELECT count(*) FROM mail WHERE state='answered'") == [(5,)]:
                break
            time.sleep(.05)
        self.assertEqual(self.rows("SELECT body,answer FROM mail ORDER BY seq"),
                         [(s, "for-" + s) for s in ("first-1", "first-2", "first-3", "next-4", "next-5")])
        time.sleep(1.5)
        def inputs():
            return [r["messages"][-1]["content"][0]["text"] for r in self.requests
                    if "hold-busy" in str(r) and r["messages"][-1]["role"] == "user"
                    and "[peer]" in str(r["messages"][-1])]
        self.assertEqual(len(inputs()), 2)
        first, second = inputs()
        self.assertRegex(first, r"(?s)first-1.*first-2.*first-3")
        self.assertNotIn("first-", second)
        self.assertRegex(second, r"(?s)next-4.*next-5")
        events = [json.loads(line) for line in Path(main.path).read_text().splitlines()]
        displayed = [e["content"] for e in events if e.get("customType") == "peer" and e["display"]]
        self.assertEqual(displayed, inputs())
        main.submit("/reload", "Reloaded keybindings")
        time.sleep(1.2)
        self.assertEqual(len(inputs()), 2)

    def test_deferred_turn_while_another_settlement_listener_is_running(self):
        plugin = self.home / "listener.ts"
        plugin.write_text("""
          import { writeFileSync } from "node:fs";
          export default pi => {
            let first = true;
            pi.on("before_agent_start", () => ({ message:
              { customType: "memory", content: "private-memory", display: false }
            }));
            pi.on("agent_settled", async () => {
              if (!first) return;
              first = false;
              writeFileSync("delaying", "yes");
              await new Promise(resolve => setTimeout(resolve, 3100));
            });
          }
        """)
        a = Terminal(self, "client")
        b = Terminal(self, "receiver", "--peer-name", "main", "-e", str(plugin))
        b.submit("work", "fixture-response")
        for _ in range(80):
            if (self.home / "receiver/delaying").exists():
                break
            time.sleep(.02)
        self.assertTrue((self.home / "receiver/delaying").exists())
        a.send(self, "main", "deferred", "ask")
        a.wait("reported-reply-deferred")
        self.assertEqual(len(self.requests), 5)
        self.assertEqual(self.rows("SELECT state FROM mail"), [("answered",)])

    def test_offline_and_draft(self):
        a, b = Terminal(self, "one"), Terminal(self, "two")
        b.start("Bob")
        b.stop()
        a.submit("/peer", "No online peers")
        _, error = self.call(a, "offline", op="ask", name="Bob", text="not sent")
        self.assertIn("offline", error)
        self.assertEqual(self.rows("SELECT * FROM mail"), [])
        b = Terminal(self, "two", "--session", b.path)
        os.write(b.master, b"pending-draft")
        b.wait("pending-draft")
        a.send(self, "Bob", "delayed")
        time.sleep(1.3)
        self.assertEqual(len(self.requests), 5)
        b.submit("-end", "fixture-response")
        a.wait("reported-reply-delayed")
        self.assertIn("pending-draft-end", str(self.requests[5]))
        self.assertNotIn("delayed", str(self.requests[5]["messages"][-1]))
        self.assertEqual(len(self.requests), 8)

    def test_peer_name_conflict_reload_and_unsaved_exit(self):
        first = Terminal(self, "one", "--peer-name", "Blue")
        second = Terminal(self, "two", "--peer-name", "blue")
        if "already taken" not in second.ready:
            second.wait("already taken")
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("Blue",)])
        first.submit("/peer name Red", "😎 Red")
        first.submit("/reload", "Reloaded keybindings")
        second.send(self, "Red", "same-session", "tell")
        second.wait("reported-reply-same-session")
        first.stop()
        second.submit("/peer name Red", "😎 Red")
        original = Terminal(self, "one", "--session", first.path)
        if "continuing unnamed" not in original.ready:
            original.wait("continuing unnamed")
        original.submit("/peer leave", "forgotten")
        original.stop()
        second.submit("/peer leave", "forgotten")
        original = Terminal(self, "one", "--session", first.path)
        original.submit("/peer", "No online peers")
        self.assertEqual(len(self.requests), 4)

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
        b.send(self, "Blue", "after-reload", "tell")
        a.wait("after-reload")

    def test_startup_busy_retries_name_and_accepted_messages(self):
        a = Terminal(self, "one", "--peer-name", "Blue")
        b = Terminal(self, "two")
        b.start("Before")
        os.write(b.master, b"draft")
        b.wait("draft")
        a.send(self, "Before", "offline-locked", "tell")
        b.stop()
        db = sqlite3.connect(self.home / ".pi/agent/pi-peer/mail.db")
        db.execute("BEGIN IMMEDIATE")
        try:
            c = Terminal(self, "two", "--session", b.path, "--peer-name", "After")
        finally:
            db.close()
        c.wait("offline-locked")
        self.assertEqual(self.rows("SELECT name FROM contacts ORDER BY name"), [("After",), ("Blue",)])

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
        sender.submit("/peer", "Alice#")
        sender.submit("/peer ask Alice outdated", "List online peers")
        self.assertEqual(self.rows("SELECT * FROM mail"), [])
        sender.send(self, "Alice", "any news?")
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("Alice",)])
        self.assertEqual(self.rows("SELECT body FROM mail"), [("any news?",)])
        sender.wait("reported-reply-any news?")
        self.assertEqual(len(self.requests), 6)

    def test_name_tool_on_first_prompt(self):
        a = Terminal(self, "left")
        self.calls["name"] = dict(op="name", name="小蓝")
        a.submit("provider-call-name", "Publish this peer name?")
        a.submit("\x1b[B", "tool-finished-2")
        self.assertEqual(self.rows("SELECT name FROM contacts"), [])
        a.submit("provider-call-name", "Publish this peer name?")
        a.submit("", "tool-finished-4")
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("小蓝",)])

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
        self.assertIn("B", preview["preview"])
        send(type="response", id=preview["id"], ok=False, text="cancelled")
        remote.wait(quote_done)
        receive("done")
        receive("release")
        self.assertEqual(self.rows("SELECT * FROM mail"), [])
        ask_done = f"tool-finished-{len(self.requests) + 2}"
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
        result = receive("request")
        self.assertEqual((result["action"], result["token"], result["text"]),
                         ("resume", deferred["id"], "reply-做得怎么样了"))
        send(type="response", id=result["id"], ok=True, text="")
        remote.submit("问问 B 做得怎么样了", "reported-reply-做得怎么样了")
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
        os.write(b.master, b"draft")
        b.wait("draft")
        a.send(self, "Bob", "private-mail")
        b.stop()
        for mode in ["baseline", "enabled"]:
            subprocess.run(["node", str(Path(__file__).with_name("delegation.mjs")), mode],
                           cwd=self.home, env=self.env, check=True, timeout=40)
            for request in self.requests[-2:]:
                self.assertNotIn("private-mail", str(request))
                self.assertFalse(any(t["function"]["name"] == "peer" for t in request.get("tools", [])))
            self.assertIn("first-step", str(self.requests[-1]["messages"]))
            self.assertIn("continue-step", str(self.requests[-1]["messages"]))
        self.assertEqual(len(self.requests), 8)
        self.assertEqual(self.rows("SELECT body,state FROM mail"), [("private-mail", "delivered")])
