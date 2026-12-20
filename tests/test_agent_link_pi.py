"""Real Pi RPC + a local stub model. Opt in to open a disposable public tunnel."""
import json
import os
import queue
import shlex
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from test_agent_link import ROOT, SCRIPT, module


class Model(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.prompts.append(str(body["messages"][-1]))
        self.server.started.set()
        self.server.release.wait(10)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        # Model the normal skill flow: a tool call, then a reply using its verified invitation.
        response, finish = {"role": "assistant", "content": "ok"}, "stop"
        if self.server.open_command and len(self.server.prompts) == 1:
            call = {"name": "bash", "arguments": json.dumps({"command": self.server.open_command})}
            response = {"role": "assistant", "tool_calls": [
                {"index": 0, "id": "call_open", "type": "function", "function": call}]}
            finish = "tool_calls"
        elif self.server.open_command and len(self.server.prompts) == 2:
            # Pi appends an exit-code note when the host reports a missing prerequisite.
            result, _ = json.JSONDecoder().raw_decode(body["messages"][-1]["content"])
            response["content"] = result.get("message") or result["error"]
        for delta, reason in [(response, None), ({}, finish)]:
            chunk = {"id": "chatcmpl-1", "object": "chat.completion.chunk", "created": 1, "model": "test",
                     "choices": [{"index": 0, "delta": delta, "finish_reason": reason}]}
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")


SKILL = ROOT / "skills/agent-link"
WAKE_PACKAGE = ROOT / "packages/pi-wake"
WAKE_SKILL = WAKE_PACKAGE / "skills/pi-wake"


class SkillEntryTests(unittest.TestCase):
    def test_bundled_commands_do_not_assume_project_cwd(self):
        with tempfile.TemporaryDirectory() as cwd:
            for skill in (SKILL, WAKE_SKILL):
                with self.subTest(skill=skill.name):
                    doc = (skill / "SKILL.md").read_text()
                    self.assertNotIn("./scripts/", doc)
                    script = skill / "scripts" / skill.name
                    if skill == SKILL:
                        entry = f"<skill-dir>/scripts/{skill.name} receive --detach"
                        self.assertIn(entry, doc)
                        args = shlex.split(entry.replace("<skill-dir>", shlex.quote(str(skill))))
                    else:
                        args = [str(script), "after"]
                    subprocess.run([*args, "--help"], cwd=cwd, check=True, capture_output=True, timeout=5)


@unittest.skipUnless(shutil.which("pi"), "requires Pi")
class PiTests(unittest.TestCase):
    def setUp(self):
        home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.project = home / "project"
        self.other = home / "other"
        self.project.mkdir()
        self.other.mkdir()
        self.agent = home / ".pi/agent"
        self.agent.mkdir(parents=True)
        self.env = dict(HOME=str(home), PATH=os.environ["PATH"], XDG_CACHE_HOME=str(home / "cache"),
                        PI_OFFLINE="1", AGENT_LINK_NOTIFY="0", AGENT_LINK_OUT=str(home / "out"),
                        AGENT_LINK_STATE_DIR=str(home / "state"), AGENT_LINK_CLOUDFLARED=str(home / "disabled"))

    def install_skill(self):
        directory = self.project / ".agents/skills"
        directory.mkdir(parents=True)
        (directory / "agent-link").symlink_to(SKILL, target_is_directory=True)

    def package(self, command, *flags):
        result = subprocess.run(["pi", command, "--approve", *flags, str(WAKE_PACKAGE)],
                                cwd=self.project, env=self.env, text=True, capture_output=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)

    def start_model(self):
        self.model = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Model))
        self.model.prompts = []
        self.model.open_command = None
        self.model.started = threading.Event()
        self.model.release = threading.Event()
        self.model.release.set()
        threading.Thread(target=self.model.serve_forever, daemon=True).start()
        self.addCleanup(self.model.shutdown)
        provider = {"baseUrl": f"http://127.0.0.1:{self.model.server_port}/v1", "api": "openai-completions",
                    "apiKey": "test", "models": [{"id": "test"}]}
        (self.agent / "models.json").write_text(json.dumps({"providers": {"mock": provider}}))

    def rpc(self, directory, *args):
        pi = subprocess.Popen(["pi", "--mode", "rpc", "--approve", "--no-session", "--no-mcp",
                               "--no-prompt-templates", "--no-context-files", *args],
                              cwd=directory, env=self.env, text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL)
        events = queue.Queue()

        def read():
            for line in pi.stdout:
                events.put(json.loads(line))

        def stop():
            pi.stdin.close()
            try:
                pi.wait(timeout=5)
            except subprocess.TimeoutExpired:
                pi.kill()
                pi.wait()
            pi.stdout.close()

        self.addCleanup(stop)
        threading.Thread(target=read, daemon=True).start()

        def send(kind, **payload):
            pi.stdin.write(json.dumps({"type": kind, **payload}) + "\n")
            pi.stdin.flush()

        def until(kind, timeout=10):
            deadline = time.monotonic() + timeout
            while True:
                event = events.get(timeout=max(0, deadline - time.monotonic()))
                if event["type"] == kind:
                    return event

        return send, until

    def check_scope(self, directory, scope):
        send, until = self.rpc(directory)
        send("get_commands")
        commands = until("response")["data"]["commands"]
        skills = [c["sourceInfo"] for c in commands if c["name"] == "skill:pi-wake"]
        self.assertEqual([(s["scope"], s["origin"]) for s in skills], [(scope, "package")] if scope else [])

    def test_project_and_user_install_and_remove(self):
        self.package("install", "--local")
        self.check_scope(self.project, "project")
        self.check_scope(self.other, None)
        self.package("remove", "--local")
        self.check_scope(self.project, None)
        self.package("install")
        self.check_scope(self.other, "user")
        self.package("remove")
        self.check_scope(self.other, None)

    def cli(self, *args):
        return json.loads(subprocess.check_output([str(SCRIPT), *args], env=self.env, text=True, timeout=10))

    def wake(self, *args):
        script = WAKE_SKILL / "scripts/pi-wake"
        return json.loads(subprocess.check_output([str(script), *args], env=self.env, text=True, timeout=10))

    def test_standalone_wake_timer_and_external_event(self):
        self.package("install", "--local")
        self.start_model()
        send, until = self.rpc(self.project, "--model", "mock/test")
        send("get_commands")
        skills = [c["name"] for c in until("response")["data"]["commands"] if c["source"] == "skill"]
        self.assertEqual(skills, ["skill:pi-wake"])
        send("get_state")
        self.env["PI_SESSION_ID"] = until("response")["data"]["sessionId"]
        self.wake("emit", "--source", "build", "--kind", "finished")
        until("agent_end")
        self.assertIn("build:", self.model.prompts[0])
        self.assertIn("finished", self.model.prompts[0])
        self.wake("after", "0.2", "--label", "reminder")
        until("agent_end")
        self.assertIn("reminder", self.model.prompts[1])
        self.assertEqual(self.wake("list")["jobs"], [])
        job = self.wake("every", "1", "--label", "recurring")["job"]
        until("agent_end")
        self.assertIn("recurring", self.model.prompts[-1])
        until("agent_end")
        self.wake("cancel", job["id"])
        time.sleep(2.2)
        self.assertEqual(len(self.model.prompts), 4)

    def test_pi_host_requires_active_wake_before_starting(self):
        self.install_skill()
        self.start_model()
        self.model.open_command = shlex.join([str(SCRIPT), "receive", "--detach"])
        send, until = self.rpc(self.project, "--model", "mock/test", "--tools", "read,bash")
        send("prompt", message="link start")
        reply = until("agent_end")["messages"][-1]["content"][0]["text"]
        self.assertIn("pi-wake", reply)
        self.assertIn("/reload", reply)
        self.assertIn("needs_pi_wake", self.model.prompts[1])
        self.assertFalse(Path(self.env["AGENT_LINK_STATE_DIR"]).exists())
        self.assertFalse((self.project / ".pi/settings.json").exists())

    def test_standalone_cli_without_wake_still_transfers(self):
        self.install_skill()
        self.start_model()
        send, until = self.rpc(self.project, "--model", "mock/test")
        send("get_state")
        self.env["PI_SESSION_ID"] = until("response")["data"]["sessionId"]
        state = self.cli("receive", "--local", "--detach")
        self.addCleanup(self.cli, "close", state["token"])
        self.cli("send", state["link"], "normal delivery")
        self.assertEqual(self.cli("recv", state["token"])["messages"][0]["text"], "normal delivery")
        time.sleep(1.5)
        self.assertEqual(self.model.prompts, [])

    def test_busy_session_defers_both_receipts_then_wakes(self):
        self.install_skill()
        self.package("install", "--local")
        self.start_model()
        send, until = self.rpc(self.project, "--model", "mock/test")
        send("get_state")
        self.env["PI_SESSION_ID"] = until("response")["data"]["sessionId"]
        state = self.cli("receive", "--local", "--detach")
        self.addCleanup(self.cli, "close", state["token"])
        self.model.release.clear()
        try:
            send("prompt", message="Keep this turn busy")
            self.assertTrue(self.model.started.wait(5))
            # Corrupt or linked jobs must not wake a session when the CLI wouldn't list them.
            jobs = Path(self.env["XDG_CACHE_HOME"], "pi-wake/jobs", self.env["PI_SESSION_ID"])
            jobs.mkdir(parents=True)
            for key, interval in [("a" * 16, 1), ("b" * 16, 0)]:
                job = dict(id=key, label="invalid_timer", due=1, interval=interval)
                path = jobs / (key + ".json")
                if not interval:
                    path.symlink_to(self.project / "unrelated.json")
                path.write_text(json.dumps(job))
            self.assertEqual(self.wake("list")["jobs"], [])
            self.cli("send", state["link"], "private text")
            req = module.client_request(state["link"] + "/file?name=private.png", method="PUT", data=b"example")
            with module.open_http(req, 5) as resp:
                self.assertEqual(resp.status, 200)
            time.sleep(1.3)  # At least one scan while the model is still busy.
            self.assertEqual(len(self.model.prompts), 1)
            send("get_state")
            response = until("response")
            while response["command"] != "get_state":
                response = until("response")
            self.assertEqual(response["data"]["pendingMessageCount"], 0)
        finally:
            self.model.release.set()
        until("agent_end")
        until("agent_end")
        self.assertEqual(len(self.model.prompts), 2)
        receipt = self.model.prompts[-1]
        self.assertIn("message(s)", receipt)
        self.assertIn("file(s)", receipt)
        self.assertNotIn("private", receipt)
        self.assertNotIn("invalid_timer", receipt)

    def test_link_start_then_idle_file_delivery(self):
        live = os.getenv("AGENT_LINK_LIVE_TEST") == "1"
        if live:
            self.env.pop("AGENT_LINK_CLOUDFLARED")
        self.install_skill()
        self.package("install", "--local")
        self.start_model()
        self.model.open_command = shlex.join([str(SCRIPT), "receive", "--detach"] + ([] if live else ["--local"]))
        send, until = self.rpc(self.project, "--model", "mock/test", "--tools", "read,bash")
        try:
            send("get_commands")
            commands = until("response")["data"]["commands"]
            link_skill, = [c for c in commands if c["name"] == "skill:agent-link"]
            self.assertNotEqual(link_skill["sourceInfo"]["origin"], "package")
            self.assertIn("link start", link_skill["description"])
            send("prompt", message="link start")
            result = until("agent_end", 140 if live else 15)
            self.assertIn("link start", self.model.prompts[0])
            state = self.cli("status")
            self.assertTrue(state["active"])
            self.assertEqual(result["messages"][-1]["content"][0]["text"], state["message"])
            # No further user prompt. A guest uploads only a file, via HTTP.
            req = module.client_request(state["link"] + "/file?name=private.png", method="PUT", data=b"sample")
            with module.open_http(req, 20) as resp:
                self.assertEqual(resp.status, 200)
            until("agent_end", 15)
            self.assertEqual(len(self.model.prompts), 3)
            receipt = self.model.prompts[-1]
            self.assertIn("agent-link:", receipt)
            self.assertIn("file(s)", receipt)
            self.assertNotIn("private.png", receipt)
            self.assertNotIn(state["token"], receipt)
            self.assertFalse(list(Path(self.env["XDG_CACHE_HOME"], "pi-wake/inbox").glob("*/*.json")))
        finally:
            for path in Path(self.env["AGENT_LINK_STATE_DIR"]).glob("*.json"):
                if json.loads(path.read_text()).get("active"):
                    self.cli("close", path.stem)
