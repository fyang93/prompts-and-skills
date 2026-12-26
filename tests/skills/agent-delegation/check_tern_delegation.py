"""Real local Tern and interactive Pi; no user credentials, network models or shared daemon."""
from concurrent.futures import ThreadPoolExecutor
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
    leaf_release = threading.Event()
    snapshot_release = threading.Event()
    cancel_release = threading.Event()
    leaves = {}
    writers = threading.Barrier(2)
    steering = {name: (threading.Event(), threading.Event()) for name in ("steer-start", "steer-middle")}

    def log_message(self, *_):
        pass

    def do_POST(self):
        messages = json.loads(self.rfile.read(int(self.headers["content-length"])))["messages"]
        task = next(m["content"] for m in reversed(messages) if m["role"] == "user")
        if isinstance(task, list):
            task = task[0]["text"]
        if task in self.steering:
            ready, release = self.steering[task]
            ready.set()
            release.wait(25)
        if task == "interrupted-child":
            self.running.set()
            self.release.wait(20)
        if task == "collect-blocked":
            self.snapshot_release.wait(20)
        if task == "slow":
            time.sleep(2)
        if task == "cancel-by-receipt":
            self.cancel_release.wait(25)
            self.close_connection = True
            return
        if task == "cancel":
            time.sleep(5)
        self.send_response(200)
        self.close_connection = True
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        delta = {"role": "assistant", "content": "answer: " + task + "!"}
        if task == "blue":
            prior = json.dumps(messages[:-1])
            delta["content"] = "key=42; blue" if "remember key=42" in prior and "which color?" in prior else "context lost"
        if task == "remember key=42":
            delta["content"] = "which color?"
        finish = "stop"
        command = None
        if task.startswith("leaf-"):
            if task == "leaf-async":
                self.leaf_release.wait(25)
            token = uuid4().hex
            self.leaves.setdefault(task, []).append(token)
            delta["content"] = token
        if task == "interrupt-parent":
            command = shlex.join([str(CLI), "run", "--task", "interrupted-child"])
        if task in ("tree-sync", "tree-async"):
            command = shlex.join([str(CLI), "run", "--task", task.replace("tree-", "leaf-")])
            if task == "tree-async":
                command = 'mkdir leaf && cd leaf && ' + command + ' --async'
        if task == "tree-review":
            command = shlex.join([str(CLI), "run", "--kind", "codex", "--task", "Verify-" + uuid4().hex]) + " || :"
        if task == "finish-tree":
            lookup = "import json,sys; job, = json.load(sys.stdin); print(job['receipt'])"
            cli = shlex.quote(str(CLI))
            command = (f'test "$({cli} pending)" = "[]" && '
                       f'id=$(cd leaf && {cli} pending | python3 -c {shlex.quote(lookup)}) && '
                       f'{cli} collect "$id" | grep -q wrong_directory && cd leaf && {cli} collect "$id"')
        if task.startswith("write-"):
            side = task[-1]
            if messages[-1]["role"] == "user":
                self.writers.wait(20)
            command = (f"echo {side} > result && git add result && git commit -qm {side} && "
                       f"grep -qx {side} result && echo passed-{side} && git rev-parse HEAD")
        if task.startswith("review-"):
            _, own, other = task.split("-")
            command = f"grep -qx {own} result && git show {shlex.quote(other)}:result"
        if command and messages[-1]["role"] == "tool":
            content = messages[-1]["content"]
            if isinstance(content, list):
                content = content[0]["text"]
            delta["content"] = content.strip().splitlines()[-1] if task.startswith(("tree-", "finish-")) else content.strip()
        if command and messages[-1]["role"] == "user":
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


def check_steer(call, tabs, before):
    """Two updates spanning provisional stops, then automatic cleanup and continuation."""
    job = call("run", "--async", "--task", "steer-start")
    receipt, pane = job["receipt"], job["pane"]
    try:
        for current, update in [("steer-start", "steer-middle"), ("steer-middle", "steer-final")]:
            ready, release = Model.steering[current]
            assert ready.wait(15), current
            state, = (s for s in call("status") if s["receipt"] == receipt)
            assert state["status"] == "running" and state["pane"] == pane, state
            assert call("steer", receipt, "--task", update) == dict(status="queued", receipt=receipt, pane=pane)
            release.set()
        assert call("wait", receipt)["status"] == "ready"
        assert call("steer", receipt, "--task", "late", code=1)["reason"] == "not_running"
        state, = (s for s in call("status") if s["receipt"] == receipt)
        assert state["status"] == "done" and state["resource"] == "gone", state
        result = call("collect", receipt)
        assert result["result"] == "answer: steer-final!" and tabs() == before, result
        follow = call("ask", receipt, "--task", "after-steer")
        assert follow["result"] == "answer: after-steer!" and tabs() == before, follow
        print("PASS: two Pi steers, same receipt, final answer, cleanup, ask", flush=True)
    finally:
        for _, release in Model.steering.values():
            release.set()


def check_recursive(call, tabs, before):
    # The intermediate Pi itself runs the CLI, not a shell impersonating its session.
    sync = call("run", "--task", "tree-sync", "--", "--tools", "bash")
    assert json.loads(sync["result"])["result"] == Model.leaves["leaf-sync"][0], sync
    assert not sync.get("pendingChildren") and tabs() == before
    try:
        early = call("run", "--task", "tree-async", "--", "--tools", "bash")
        leaf = json.loads(early["result"])
        assert leaf["status"] == "submitted" and early["pendingChildren"] == 1, early
        assert early["pane"] not in tabs() and leaf["pane"] in tabs()
        assert not call("pending")
        assert call("collect", leaf["receipt"], code=1)["status"] == "unconfirmed"
    finally:
        Model.leaf_release.set()
    wait(lambda: tabs() == before)
    done = call("ask", early["receipt"], "--task", "finish-tree")
    collected = json.loads(done["result"])
    assert collected["receipt"] == leaf["receipt"] and Model.leaves["leaf-async"] == [collected["result"]]
    assert not done.get("pendingChildren") and tabs() == before and not call("pending")
    print("PASS: recursive Pi, synchronous and early return", flush=True)


def check_worktrees(root, call, tabs, before):
    repo = root / "repo"
    repo.mkdir()
    def git(*args):
        subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True)
    git("init", "-q")
    git("config", "user.email", "test@localhost")
    git("config", "user.name", "Test")
    git("commit", "--allow-empty", "-qm", "base")
    dirs = [root / name for name in ("left", "right")]
    for directory in dirs:
        git("worktree", "add", "-qb", directory.name, str(directory))
    jobs = [call("run", "--async", "--task", "write-" + side, "--", "--tools", "bash", cwd=directory)
            for side, directory in zip("AB", dirs)]
    assert call("collect", jobs[0]["receipt"], code=1, cwd=dirs[1])["status"] == "unconfirmed"
    commits = []
    for side, job, directory in zip("AB", jobs, dirs):
        result = call("collect", job["receipt"], cwd=directory)
        test, commit = result["result"].splitlines()
        assert test == "passed-" + side and (directory / "result").read_text().strip() == side
        assert commit == subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=directory, text=True).strip()
        commits.append(commit)
    for side, other, job, directory, commit in zip("AB", "BA", jobs, dirs, reversed(commits)):
        review = call("ask", job["receipt"], "--task", f"review-{side}-{commit}", cwd=directory)
        assert review["result"] == other and not call("pending", cwd=directory)
    assert not (repo / "result").exists() and tabs() == before
    print("PASS: concurrent worktrees and reciprocal review", flush=True)


def configure_pi(root, url):
    agent = root / ".pi/agent"
    agent.mkdir(parents=True, exist_ok=True)
    (agent / "models.json").write_text(json.dumps({"providers": {"local-test": dict(
        baseUrl=url, api="openai-completions", apiKey="unused", models=[dict(id="probe"), dict(id="alternate", reasoning=True)])}}))
    (agent / "settings.json").write_text(json.dumps(dict(defaultProvider="local-test", defaultModel="probe",
                                                         defaultProjectTrust="never")))
    return agent


def exercise(root, url):
    agent = configure_pi(root, url)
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

        def call(*args, code=0, cli=CLI, cwd=root):
            proc = subprocess.run([cli, *args], cwd=cwd, env=caller, capture_output=True, text=True, timeout=45)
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
            check_steer(call, tabs, before)
            # Cancel exactly one live turn, not a sibling or a user's draft.
            stop, sibling = call("batch", "--async", "cancel-by-receipt", "not-cancelled")
            receipt, pane = stop["receipt"], stop["pane"]
            try:
                pid = json.loads(tern("process", pane, "--json"))["foreground"]["pid"]
                assert call("cancel", receipt, sibling["receipt"], code=1)["reason"] == "invalid_receipt"
                assert call("cancel", receipt, cwd=agent, code=1)["status"] == "unconfirmed"
                tern("send", pane, "text", "KEEP_DRAFT")
                wait(lambda: "KEEP_DRAFT" in tern("capture", pane))
                assert call("steer", receipt, "--task", "do not send", code=1)["reason"] == "draft_present"
                assert call("cancel", receipt, code=1)["reason"] == "draft_present"
                assert "KEEP_DRAFT" in tern("capture", pane)
                tern("send", pane, "keys", "ctrl+u")
                wait(lambda: "KEEP_DRAFT" not in tern("capture", pane))
                with ThreadPoolExecutor(1) as workers:
                    waiting = workers.submit(call, "wait", receipt)
                    result = call("cancel", receipt)
                    assert result["status"] == "cancelled" and result["cleanup"] == "closed", result
                    assert waiting.result() == result
                assert pane not in tabs() and call("collect", receipt) == result
                if Path("/proc/self").exists():
                    wait(lambda: not Path(f"/proc/{pid}").exists())
                assert [j["receipt"] for j in call("pending")] == [sibling["receipt"]]
                assert call("wait", sibling["receipt"])["status"] == "ready"
                assert call("cancel", sibling["receipt"], code=1)["reason"] == "not_running"
                assert call("collect", sibling["receipt"])["result"] == "answer: not-cancelled!"
                assert not call("pending") and tabs() == before
                print("PASS: cancel one Pi receipt, preserving draft and sibling", flush=True)
            finally:
                Model.cancel_release.set()
            single = call("run", "--task", "one\n'$(echo never)'")
            assert single["result"] == "answer: one\n'$(echo never)'!" and single["cleanup"] == "closed"
            assert tabs() == before
            sessions = agent / "sessions"
            prior = set(sessions.glob("*/*.jsonl"))
            first = call("run", "--task", "remember key=42", "--model", "local-test/alternate",
                         "--thinking", "high", "--", "--no-tools")
            assert first["result"] == "which color?" and first["cleanup"] == "closed"
            child, = set(sessions.glob("*/*.jsonl")) - prior
            assert tabs() == before and not call("pending")
            # An account change must block the old explicit ID, not silently use the new default.
            catalog = agent / "models.json"
            saved = catalog.read_text()
            catalog.write_text(saved.replace('"alternate"', '"alternate-plus"'))
            try:
                denied = call("ask", first["receipt"], "--task", "blue", code=1)
                assert denied["reason"] == "exact_pi_model_required" and tabs() == before, denied
            finally:
                catalog.write_text(saved)
            second = call("ask", first["receipt"], "--task", "blue")
            assert second["result"] == "key=42; blue" and second["cleanup"] == "closed", second
            assert second["pane"] != first["pane"] and tabs() == before
            assert set(sessions.glob("*/*.jsonl")) - prior == {child}
            assert call("ask", first["receipt"], "--task", "duplicate", code=1)["reason"] == "receipt_unavailable"
            events = [json.loads(line) for line in child.read_text().splitlines()]
            assert [e["message"]["model"] for e in events if e.get("message", {}).get("role") == "assistant"] == ["alternate"] * 2
            assert {e["thinkingLevel"] for e in events if e["type"] == "thinking_level_change"} == {"high"}
            # Even two simultaneous continuations cannot run the same step twice.
            def race(_):
                proc = subprocess.run([CLI, "ask", second["receipt"], "--task", "race"], cwd=root,
                                      env=caller, capture_output=True, text=True, timeout=45)
                return json.loads(proc.stdout)
            with ThreadPoolExecutor(2) as workers:
                contenders = list(workers.map(race, range(2)))
            winner, = [s for s in contenders if s.get("result") == "answer: race!"]
            assert sum(e.get("message", {}).get("role") == "user"
                       for e in map(json.loads, child.read_text().splitlines())) == 3
            assert tabs() == before and not call("pending")
            # Mere takeover can leave the file unchanged: never write into an
            # already reopened session or close the user's replacement tab.
            session = json.loads(tern("ls", "--json"))["sessions"][0]["id"]
            manual = str(json.loads(tern("new", "tab", str(session), "--json", "--", "exec", "env",
                                         "PATH=" + env["PATH"], "HOME=" + str(root),
                                         "PI_CODING_AGENT_DIR=" + str(agent), "pi", "--session", str(child)))["block"])
            try:
                wait(lambda: "answer: race!" in tern("capture", manual))
                assert call("ask", winner["receipt"], "--task", "collision", code=1)["reason"] == "session_in_use"
                assert manual in tabs() and "collision" not in child.read_text()
            finally:
                tern("close", manual)
            child.write_text(child.read_text().replace("key=42", "key=24", 1))
            assert call("ask", winner["receipt"], "--task", "changed", code=1)["reason"] == "session_changed"
            assert tabs() == before
            check_recursive(call, tabs, before)
            check_worktrees(root, call, tabs, before)
            # A slow receipt must not hold a ready sibling or be consumed by a snapshot.
            slow, fast = call("batch", "--async", "collect-blocked", "collect-ready")
            try:
                assert call("wait", fast["receipt"])["status"] == "ready"
                pending, done = call("collect", "--async", slow["receipt"], fast["receipt"])
                assert pending["status"] == "submitted" and not pending["wake"]
                assert done["result"] == "answer: collect-ready!"
                assert [job["receipt"] for job in call("pending")] == [slow["receipt"]]
            finally:
                Model.snapshot_release.set()
            assert call("wait", slow["receipt"])["status"] == "ready"
            assert call("collect", "--async", slow["receipt"])["result"] == "answer: collect-blocked!"
            assert not call("pending") and tabs() == before
            # Reject a stale provider before launching; use the explicit model across the batch.
            assert call("run", "--model", "old/alternate", "--task", "stale", code=1)["reason"] == "exact_pi_model_required"
            assert tabs() == before
            sessions = agent / "sessions"
            prior = set(sessions.glob("*/*.jsonl"))
            a, b = call("batch", "--async", "--model", "local-test/alternate", "--thinking", "high",
                        "--label", "Same", "first", "--label", "Same", "second")
            wait(lambda: tabs() == before)
            assert {r["receipt"] for r in call("pending")} == {a["receipt"], b["receipt"]}
            assert call("ask", a["receipt"], "--task", "skip", code=1)["reason"] == "reply_uncollected"
            ready = call("wait", b["receipt"], a["receipt"])
            assert ready == [dict(status="ready", receipt=j["receipt"]) for j in [b, a]]
            answers = call("collect", "--async", b["receipt"], a["receipt"])
            assert [r["result"] for r in answers] == ["answer: second!", "answer: first!"]
            children = set(sessions.glob("*/*.jsonl")) - prior
            assert len(children) == 2
            for child in children:
                events = [json.loads(line) for line in child.read_text().splitlines()]
                assert [e["modelId"] for e in events if e["type"] == "model_change"] == ["alternate"]
                assert [e["thinkingLevel"] for e in events if e["type"] == "thinking_level_change"] == ["high"]
            # Simulate a busy parent: a wake is queued but not yet sent by pi-wake.
            caller.update(PI_WAKE_ACTIVE_SESSION=sid, XDG_CACHE_HOME=str(root / "cache"))
            submitted = call("run", "--async", "--keep", "--model", "local-test/probe", "--thinking", "off",
                             "--label", "Review", "--task", "one")
            inbox = root / "cache/pi-wake/inbox" / sid
            wait(lambda: list(inbox.glob("*.json")))
            assert call("close", submitted["receipt"], code=1)["reason"] == "reply_uncollected"
            assert call("wait", submitted["receipt"])["status"] == "ready"
            kept = call("collect", "--async", submitted["receipt"], "--keep")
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
            bridge.write_text(bridge.read_text().replace(r"turn?.client.write('started\n')", "turn?.client.destroy()"))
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
