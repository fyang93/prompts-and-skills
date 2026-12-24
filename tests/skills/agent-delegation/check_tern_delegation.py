"""Real local Tern and interactive Pi; no user credentials, network models or shared daemon."""
import json
import os
import shlex
import shutil
from pathlib import Path
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from uuid import uuid4

from delegation_drafts import check_drafts

CLI = Path(__file__).resolve().parents[3] / "skills/agent-delegation/scripts/delegate"


class Model(BaseHTTPRequestHandler):
    running = threading.Event()
    release = threading.Event()

    def log_message(self, *_):
        pass

    def do_POST(self):
        messages = json.loads(self.rfile.read(int(self.headers["content-length"])))["messages"]
        task = next(m["content"] for m in reversed(messages) if m["role"] == "user")
        if isinstance(task, list):
            task = task[0]["text"]
        if task == "interrupted-child":
            self.running.set()
            self.release.wait(20)
        if task == "slow":
            time.sleep(2)
        if task == "cancel":
            time.sleep(5)
        self.send_response(200)
        self.close_connection = True
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        delta = {"role": "assistant", "content": "answer: " + task + "!"}
        finish = "stop"
        if task == "interrupt-parent" and messages[-1]["role"] == "user":
            command = shlex.join([str(CLI), "run", "--task", "interrupted-child"])
            tool = dict(index=0, id="call_delegate", type="function",
                        function=dict(name="bash", arguments=json.dumps({"command": command})))
            delta = {"role": "assistant", "tool_calls": [tool]}
            finish = "tool_calls"
        for update, reason in [(delta, None), ({}, finish)]:
            chunk = dict(id="probe", object="chat.completion.chunk", model="probe",
                         choices=[dict(index=0, delta=update, finish_reason=reason)])
            self.wfile.write(("data: " + json.dumps(chunk) + "\n\n").encode())
        self.wfile.write(b"data: [DONE]\n\n")


def wait(test, seconds=15):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if value := test():
            return value
        time.sleep(.1)
    raise RuntimeError("timeout")


def exercise(root, url):
    agent = root / ".pi/agent"
    agent.mkdir(parents=True)
    (agent / "models.json").write_text(json.dumps({"providers": {"local-test": dict(
        baseUrl=url, api="openai-completions", apiKey="unused", models=[dict(id="probe"), dict(id="alternate", reasoning=True)])}}))
    (agent / "settings.json").write_text(json.dumps(dict(defaultProvider="local-test", defaultModel="probe",
                                                         defaultProjectTrust="never")))
    sock = str(root / "daemon.sock")
    env = dict(PATH=os.environ["PATH"], HOME=str(root), USER=os.environ["USER"], SHELL="/bin/sh",
               TERN_CONFIG_DIR=str(root / "config"), TERN_DAEMON_SOCKET=sock,
               PI_CODING_AGENT_DIR=str(agent), PI_SKIP_VERSION_CHECK="1", LANG="C.UTF-8")
    def tern(*args):
        return subprocess.check_output(["tern", *args], cwd=root, env=env, text=True, timeout=8)

    def tabs():
        return {str(b["id"]): t["name"] for s in json.loads(tern("ls", "--json"))["sessions"]
                for t in s["tabs"] for b in t["blocks"]}

    daemon = subprocess.Popen(["tern", "daemon", "--socket", sock], cwd=root, env=env)
    try:
        wait(lambda: Path(sock).exists())
        assert not tabs()
        sid = str(uuid4())
        parent = str(json.loads(tern("new", "session", "parent", "--json", "--", "exec", "env",
                                     "PATH=" + env["PATH"], "HOME=" + str(root),
                                     "PI_CODING_AGENT_DIR=" + str(agent), "pi",
                                     "--tools", "bash", "--session-id", sid, "parent"))["block"])
        wait(lambda: "answer: parent!" in tern("capture", parent))
        path, = agent.glob("sessions/*/*" + sid + ".jsonl")
        caller = dict(env, TERN_PANE=parent, TERN_PANE_SOCKET=sock, PI_CODING_AGENT="true",
                      PI_SESSION_ID=sid, PI_SESSION_FILE=str(path))

        def call(*args, code=0, cli=CLI):
            proc = subprocess.run([cli, *args], cwd=root, env=caller, capture_output=True, text=True, timeout=45)
            assert proc.returncode == code, (args, proc.returncode, proc.stdout, proc.stderr)
            return json.loads(proc.stdout)

        def focused():
            return next(str(b["id"]) for s in json.loads(tern("ls", "--json"))["sessions"] if s["shown"]
                        for t in s["tabs"] if t["shown"] for b in t["blocks"] if b["focused"])

        before = tabs()
        try:
            help_text = subprocess.check_output([CLI, "--help"], env=caller, cwd=root, text=True)
            assert "Tern" in help_text and "tern COMMAND --help" in help_text
            unsupported = call("run", "--kind", "unknown", "--task", "unsupported", code=1)
            assert unsupported["reference"] == "references/tern.md" and "pane" not in unsupported
            assert call("run", "--kind", "claude", "--task", "blocked", code=1)["reason"] == "user_request_required"
            caller["PI_SESSION_ID"] = str(uuid4())
            assert call("run", "--task", "blocked", code=1)["reason"] == "pi_session_required"
            caller["PI_SESSION_ID"] = sid
            assert tabs() == before
            single = call("run", "--task", "one\n'$(echo never)'")
            assert single["result"] == "answer: one\n'$(echo never)'!" and single["cleanup"] == "closed"
            assert tabs() == before
            # A provider switch must change both discovery and the actual child, not the policy file.
            policy = root / ".agents/agent-delegation.json"
            policy.parent.mkdir()
            models = ["old/alternate", "local-test/alternate", "local-test/probe"]
            policy.write_text(json.dumps({"harnesses": {"pi": {"models": models}}}))
            assert call("config")["harnesses"]["pi"]["models"] == models[1:]
            assert call("run", "--model", models[0], "--task", "stale", code=1)["reason"] == "exact_pi_model_required"
            assert tabs() == before
            sessions = agent / "sessions"
            prior = set(sessions.glob("*/*.jsonl"))
            a, b = call("batch", "--async", "--thinking", "high", "--label", "Same", "first", "--label", "Same", "second")
            wait(lambda: tabs() == before)
            assert {r["receipt"] for r in call("pending")} == {a["receipt"], b["receipt"]}
            answers = call("collect", b["receipt"], a["receipt"])
            assert [r["result"] for r in answers] == ["answer: second!", "answer: first!"]
            children = set(sessions.glob("*/*.jsonl")) - prior
            assert len(children) == 2
            for child in children:
                events = [json.loads(line) for line in child.read_text().splitlines()]
                assert [e["modelId"] for e in events if e["type"] == "model_change"] == ["alternate"]
                assert [e["thinkingLevel"] for e in events if e["type"] == "thinking_level_change"] == ["high"]
            assert json.loads(policy.read_text())["harnesses"]["pi"]["models"] == models
            # Simulate a busy parent: a wake is queued but not yet sent by pi-wake.
            caller.update(PI_WAKE_ACTIVE_SESSION=sid, XDG_CACHE_HOME=str(root / "cache"))
            submitted = call("run", "--async", "--keep", "--model", models[2], "--thinking", "off",
                             "--label", "Review", "--task", "one")
            inbox = root / "cache/pi-wake/inbox" / sid
            wait(lambda: list(inbox.glob("*.json")))
            kept = call("collect", submitted["receipt"], "--keep")
            assert not list(inbox.glob("*.json"))
            del caller["PI_WAKE_ACTIVE_SESSION"], caller["XDG_CACHE_HOME"]
            pane = kept["pane"]
            process = json.loads(tern("process", pane, "--json"))["foreground"]
            assert process["name"] == "pi" and process["pid"] > 0
            assert kept["result"] == "answer: one!" and tabs()[pane] == "Review"
            tern("send", pane, "text", "DRAFT_SENTINEL")
            wait(lambda: "DRAFT_SENTINEL" in tern("capture", pane))
            follow = call("ask", kept["receipt"], "--keep", "--task", "two")
            assert follow["pane"] == pane and follow["result"] == "answer: two!"
            assert "DRAFT_SENTINEL" in tern("capture", pane)
            assert call("close", follow["receipt"], code=1)["reason"] == "draft_present"
            tern("send", pane, "keys", "ctrl+u")
            wait(lambda: "DRAFT_SENTINEL" not in tern("capture", pane))
            assert call("close", follow["receipt"])["status"] == "closed"
            if Path("/proc/self").exists():
                wait(lambda: not Path(f"/proc/{process['pid']}").exists())
            assert call("pending") == []
            policy.unlink()
            follow = check_drafts(parent, call, lambda pane, value: tern("send", pane, "text", value),
                                  lambda pane, key: tern("send", pane, "keys", key),
                                  lambda pane: tern("capture", pane), focused, "slow")
            assert follow["result"] == "answer: slow!" and not call("pending")
            with subprocess.Popen([CLI, "run", "--task", "slow"], cwd=root, env=caller,
                                  stdout=subprocess.DEVNULL) as launcher:
                wait(lambda: len(tabs()) == 2 and call("pending"))
                launcher.kill()
            wait(lambda: tabs() == before)
            recovered, = call("pending")
            assert call("collect", recovered["receipt"])["result"] == "answer: slow!"
            cancelled = call("run", "--async", "--task", "cancel")
            tern("send", cancelled["pane"], "keys", "escape")
            wait(lambda: tabs() == before)
            failed = call("collect", cancelled["receipt"], code=1)
            assert failed["status"] == "unconfirmed" and failed["cleanup"] == "recovered"
            assert "result" not in failed and call("pending") == []

            assert "answer: parent!" in tern("capture", parent)
            # Interrupt the real parent's bash tool, not the child or the detached owner.
            tern("send", parent, "text", "interrupt-parent")
            tern("send", parent, "keys", "enter")
            try:
                assert Model.running.wait(10), tern("capture", parent)
                job, = call("pending")
                pid = json.loads(tern("process", job["pane"], "--json"))["foreground"]["pid"]
                tern("send", parent, "keys", "escape")
                wait(lambda: "Command aborted" in path.read_text())
                assert job["pane"] in tabs()
            finally:
                Model.release.set()
            wait(lambda: tabs() == before)
            if Path("/proc/self").exists():
                wait(lambda: not Path(f"/proc/{pid}").exists())
            assert call("collect", job["receipt"])["result"] == "answer: interrupted-child!"
            # The original reply can scroll off screen; the same parent must still accept input.
            tern("send", parent, "text", "after-interrupt")
            tern("send", parent, "keys", "enter")
            wait(lambda: "answer: after-interrupt!" in tern("capture", parent))
            assert "answer: parent!" in path.read_text()

            # Drop the acknowledgement after Pi accepted a prompt. The
            # dispatcher must not discard its receipt or kill active work.
            scripts = Path(shutil.copytree(CLI.parent, root / "fault"))
            bridge = scripts / "pi-bridge.ts"
            bridge.write_text(bridge.read_text().replace(r"turn?.write('started\n')", "turn?.destroy()"))
            lost = call("run", "--task", "ack-loss", cli=scripts / "delegate", code=1)
            assert lost["reason"] == "submission_unconfirmed"
            try:
                wait(lambda: "answer: ack-loss!" in tern("capture", lost["pane"]))
                assert [r["receipt"] for r in call("pending")] == [lost["receipt"]]
                assert call("collect", lost["receipt"], code=1)["reason"] == "submission_unconfirmed"
            finally:
                tern("close", lost["pane"])
        finally:
            assert tabs() == before, tabs()
    finally:
        subprocess.run(["tern", "daemon", "stop", "--socket", sock], env=env, timeout=10)
        daemon.wait(timeout=10)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer(("127.0.0.1", 0), Model) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        exercise(Path(tmp), f"http://127.0.0.1:{server.server_port}/v1")
        print("PASS: Tern delegation")
