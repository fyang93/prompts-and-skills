"""Real Claude TUI with an isolated directory and a loopback response fixture."""
from contextlib import contextmanager
import http.server
import json
import os
from pathlib import Path
import shlex
import shutil
import signal
import subprocess
import threading
import time
import unittest
from uuid import uuid4


class Provider(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        reply = "second-ok" if "Next-" in json.dumps(body.get("messages")) else "interactive-ok"
        msg = dict(id="msg_" + uuid4().hex, role="assistant", type="message",
                   content=[dict(type="text", text=reply)], model=body.get("model"),
                   stop_reason="end_turn", usage=dict(input_tokens=30, output_tokens=4))
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream" if body.get("stream") else "application/json")
        self.end_headers()
        if not body.get("stream"):
            self.wfile.write(json.dumps(msg).encode())
            return
        events = [
            ("message_start", dict(message=dict(msg, content=[], stop_reason=None))),
            ("content_block_start", dict(index=0, content_block=dict(type="text", text=""))),
            ("content_block_delta", dict(index=0, delta=dict(type="text_delta", text=reply))),
            ("content_block_stop", dict(index=0)),
            ("message_delta", dict(delta=dict(stop_reason="end_turn", stop_sequence=None), usage=dict(output_tokens=4))),
            ("message_stop", {}),
        ]
        time.sleep(2)
        try:
            for kind, data in events:
                self.wfile.write(("event: " + kind + "\ndata: " + json.dumps(dict(type=kind, **data)) + "\n\n").encode())
        except (BrokenPipeError, ConnectionResetError):
            pass  # cancellation test


@contextmanager
def claude_fixture(root, env):
    project = root / "empty"
    project.mkdir()
    (root / ".agents").mkdir()
    (root / ".agents/herdr-delegation.json").write_text('{"harnesses":{"claude":{},"agy":{}}}')
    # The launcher has a temporary policy. Herdr itself runs agy in the
    # already trusted checkout with the user's own account and native logs.
    brain = Path(".gemini/antigravity-cli/brain")
    (root / brain).parent.mkdir(parents=True)
    (root / brain).symlink_to(Path.home() / brain, target_is_directory=True)
    # Test-only Claude state: no trust decisions for any real checkout.
    (root / ".claude.json").write_text(json.dumps(dict(
        hasCompletedOnboarding=True, lastOnboardingVersion="2.1.353", theme="dark",
        projects={str(project): dict(hasTrustDialogAccepted=True)},
        customApiKeyResponses=dict(approved=["local-test"]))))
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Provider) as server:
        env.update(ANTHROPIC_BASE_URL=f"http://127.0.0.1:{server.server_port}", ANTHROPIC_API_KEY="local-test",
                   CLAUDE_CONFIG_DIR=str(root), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1",
                   DISABLE_AUTOUPDATER="1", HD_CLAUDE_FIXTURE=str(root))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            yield
        finally:
            server.shutdown()


def herdr(*args):
    result = subprocess.check_output(["herdr", *args], text=True, timeout=15)
    return json.loads(result)["result"] if result.strip() else {}


@unittest.skipUnless(os.environ.get("HD_CLAUDE_FIXTURE"), "use tests/check_herdr_goal.py")
class NativeTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(os.environ["HD_CLAUDE_FIXTURE"])
        self.assertEqual(str(self.root), os.environ["CLAUDE_CONFIG_DIR"])
        self.assertTrue(os.environ["ANTHROPIC_BASE_URL"].startswith("http://127.0.0.1:"))
        self.hd = Path(__file__).resolve().parents[1] / "skills/herdr-delegation/scripts/herdr-delegate"
        self.options = dict(cwd=self.root / "empty", env=dict(os.environ, HOME=str(self.root)))

    def call(self, *args, code=0):
        p = subprocess.run([self.hd, *args], text=True, capture_output=True, timeout=50, **self.options)
        self.assertEqual(p.returncode, code, p.stdout + p.stderr)
        return json.loads(p.stdout)

    def wait(self, ready):
        for _ in range(200):
            if ready():
                return
            time.sleep(.1)
        self.fail("state transition timed out")

    def closed(self, *panes):
        self.wait(lambda: set(panes).isdisjoint(p["pane_id"] for p in herdr("pane", "list")["panes"]))

    def test_killed_dispatcher_and_replay(self):
        label = "kill-" + uuid4().hex[:8]
        with subprocess.Popen([self.hd, "run", "--kind", "claude", "--label", label, "--task", label],
                              stdout=subprocess.DEVNULL, start_new_session=True, **self.options) as proc:
            try:
                def working():
                    state = herdr("api", "snapshot")["snapshot"]
                    tabs = {t["tab_id"] for t in state["tabs"] if t["label"] == label}
                    return any(a["tab_id"] in tabs and a["agent_status"] == "working" for a in state["agents"])
                self.wait(working)
            finally:
                if proc.poll() is None:
                    os.killpg(proc.pid, signal.SIGKILL)
        self.wait(lambda: any(p["recovered"] for p in self.call("pending")))
        job = next(p for p in self.call("pending") if p["recovered"])
        self.closed(job["pane"])
        self.assertEqual(self.call("collect", job["receipt"])["result"], "interactive-ok")

    def test_interactive_followup_and_explicit_keep(self):
        job = self.call("run", "--kind", "claude", "--keep", "--task", "First prompt")
        pane = job["pane"]
        try:
            self.assertEqual(job["cleanup"], "kept")
            agent = herdr("agent", "get", pane)["agent"]
            self.assertTrue(agent["interactive_ready"])
            self.assertEqual(agent["agent"], "claude")
            procs = herdr("pane", "process-info", "--pane", pane)["process_info"]["foreground_processes"]
            cli = next(p for p in procs if p["name"] == "claude")
            self.assertFalse({"-p", "--print"}.intersection(cli["argv"]))
            mark = "Next-" + uuid4().hex
            herdr("agent", "prompt", pane, mark, "--wait", "--until", "working", "--timeout", "5000")
            [path] = (self.root / "projects").glob("*/" + job["session"] + ".jsonl")
            def answered():
                rows = list(map(json.loads, path.read_text().splitlines()))
                return (any(r["type"] == "user" and r["message"]["content"] == mark for r in rows)
                        and any(r["type"] == "assistant" and r["message"].get("stop_reason") == "end_turn"
                                and "second-ok" in json.dumps(r["message"]["content"]) for r in rows))
            self.wait(answered)
        finally:
            herdr("pane", "close", pane)

    def test_wait_budget_does_not_kill_active_work(self):
        scripts = shutil.copytree(self.hd.parent, self.root / "budget")
        config = scripts / "config.mts"
        config.write_text(config.read_text().replace("nativeSeconds = 360", "nativeSeconds = 1"))
        self.hd = scripts / "herdr-delegate"
        job = self.call("run", "--kind", "claude", "--task", "Long job")
        self.assertEqual(job["status"], "submitted")
        self.closed(job["pane"])
        self.assertEqual(self.call("collect", job["receipt"])["result"], "interactive-ok")

    def test_tab_rolls_back_before_watcher_registration(self):
        wrapper = self.root / "herdr"
        original = shutil.which("herdr")
        wrapper.write_text("#!/bin/sh\n"
                           'if [ "$1 $2" = "pane process-info" ] && mkdir failed-once 2>/dev/null; then exit 1; fi\n'
                           f'exec {shlex.quote(original)} "$@"\n')
        wrapper.chmod(0o700)
        self.options["env"]["PATH"] = f"{self.root}:{os.environ['PATH']}"
        before = {t["tab_id"] for t in herdr("tab", "list")["tabs"]}
        self.call("run", "--kind", "claude", "--task", "Startup failure", code=1)
        self.assertTrue((self.options["cwd"] / "failed-once").is_dir())
        self.assertEqual(before, {t["tab_id"] for t in herdr("tab", "list")["tabs"]})

    def test_agy_live_handoff_and_cleanup(self):
        self.options["cwd"] = self.hd.parents[3]
        task = "Do not use tools. Reply exactly with "
        first = "confirmed-" + uuid4().hex[:8]
        job = self.call("run", "--kind", "agy", "--task", task + first)
        self.assertEqual(job["cleanup"], "closed")
        self.assertIn(first, job["result"])
        self.closed(job["pane"])
        job = self.call("run", "--kind", "agy", "--keep", "--task", task + "ready")
        pane = job["pane"]
        try:
            self.assertEqual(job["cleanup"], "kept")
            agent = herdr("agent", "get", pane)["agent"]
            self.assertTrue(agent["interactive_ready"])
            self.assertEqual(agent["agent_session"]["value"], job["session"])
            procs = herdr("pane", "process-info", "--pane", pane)["process_info"]["foreground_processes"]
            cli = next(p for p in procs if p["name"] == "agy")
            self.assertIn("--no-server", cli["argv"])
            self.assertFalse({"-p", "--print", "--prompt"}.intersection(cli["argv"]))
            mark = "second-" + uuid4().hex[:8]
            herdr("agent", "prompt", pane, task + mark, "--wait", "--until", "working", "--timeout", "8000")
            path = (self.root / ".gemini/antigravity-cli/brain" / job["session"]
                    / ".system_generated/logs/transcript_full.jsonl")
            def replied():
                rows = list(map(json.loads, path.read_text().splitlines()))
                return (sum(r["type"] == "USER_INPUT" for r in rows) == 2 and
                        rows[-1]["type"] == "PLANNER_RESPONSE" and rows[-1]["status"] == "DONE" and
                        mark in rows[-1]["content"])
            self.wait(replied)
        finally:
            herdr("pane", "close", pane)

    def test_transient_observation_failure_does_not_interrupt_work(self):
        scripts = shutil.copytree(self.hd.parent, self.root / "lookup")
        native = scripts / "native.mts"
        line = "current = await verify();"
        self.assertEqual(native.read_text().count(line), 1)
        native.write_text(native.read_text().replace(line, """
          if (!failures && !settled && !(await import('node:fs')).existsSync('missed')) {
            (await import('node:fs')).writeFileSync('missed', pane);
            throw Error('herdr_failed');
          }
        """ + line))
        self.hd = scripts / "herdr-delegate"
        job = self.call("run", "--kind", "claude", "--task", "Transient lookup")
        self.assertEqual((self.options["cwd"] / "missed").read_text(), job["pane"])
        self.assertEqual(job["result"], "interactive-ok")
        self.closed(job["pane"])

    def test_client_exits_after_proof(self):
        scripts = shutil.copytree(self.hd.parent, self.root / "after-proof")
        native = scripts / "native.mts"
        line = "pointer.proof = { ...ref, answerHash: digest(result) };"
        self.assertIn(line, native.read_text())
        native.write_text(native.read_text().replace(line, line + """
          (await import('node:fs')).writeFileSync('verified', pane);
          await sleep(2000);
        """))
        self.hd = scripts / "herdr-delegate"
        job = self.call("run", "--async", "--kind", "claude", "--task", "Exit after answer")
        verified = self.options["cwd"] / "verified"
        self.wait(verified.exists)
        self.assertEqual(verified.read_text(), job["pane"])
        info = herdr("pane", "process-info", "--pane", job["pane"])["process_info"]
        cli = next(p for p in info["foreground_processes"] if p["name"] == "claude")
        os.kill(cli["pid"], signal.SIGKILL)
        self.closed(job["pane"])
        self.assertEqual(self.call("collect", job["receipt"])["result"], "interactive-ok")

    def test_client_crash_returns_to_shell(self):
        job = self.call("run", "--async", "--kind", "claude", "--task", "Crash test")
        info = herdr("pane", "process-info", "--pane", job["pane"])["process_info"]
        cli = next(p for p in info["foreground_processes"] if p["name"] == "claude")
        os.kill(cli["pid"], signal.SIGKILL)
        self.closed(job["pane"])
        self.assertEqual(self.call("collect", job["receipt"], code=1)["status"], "unconfirmed")

    def test_cancelled_tab(self):
        job = self.call("run", "--async", "--kind", "claude", "--task", "Cancel test")
        herdr("pane", "close", job["pane"])
        self.closed(job["pane"])
        self.assertEqual(self.call("collect", job["receipt"], code=1)["status"], "unconfirmed")

    def test_unsupported_client_cannot_use_a_headless_fallback(self):
        config = self.root / ".agents/herdr-delegation.json"
        saved = config.read_text()
        before = {t["tab_id"] for t in herdr("tab", "list")["tabs"]}
        try:
            config.write_text('{"harnesses":{"thirdparty":{}}}')
            result = self.call("run", "--kind", "thirdparty", "--task", "Do not launch", code=1)
            self.assertEqual(result["reason"], "interactive_adapter_required")
            self.assertEqual(before, {t["tab_id"] for t in herdr("tab", "list")["tabs"]})
        finally:
            config.write_text(saved)

    def test_z_changed_transcript_after_closure(self):
        job = self.call("run", "--async", "--kind", "claude", "--task", "Integrity test")
        self.closed(job["pane"])
        self.wait(lambda: any(p["receipt"] == job["receipt"] and p["recovered"] for p in self.call("pending")))
        path = next(p for p in (self.root / "projects").glob("*/*.jsonl") if "Integrity test" in p.read_text())
        path.write_text(path.read_text().replace("interactive-ok", "changed"))
        self.assertEqual(self.call("collect", job["receipt"], code=1)["status"], "unconfirmed")
