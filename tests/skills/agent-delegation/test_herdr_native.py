"""Real Claude TUI with an isolated directory and a loopback response fixture."""
from contextlib import contextmanager
from hashlib import sha256
import http.server
import json
import os
from pathlib import Path
import shlex
import shutil
import signal
import subprocess
import sys
import threading
import time
import unittest
from uuid import uuid4


def reject_request(handler, status, code):
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json")
    handler.send_header("x-should-retry", "false")
    handler.end_headers()
    error = dict(type=code, code=code, message="private loopback error")
    handler.wfile.write(json.dumps(dict(type="error", error=error)).encode())


class Provider(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        messages = json.dumps(body.get("messages"))
        if "QuotaProbe-" in messages:
            return reject_request(self, 429, "insufficient_quota")
        reply = "second-ok" if "Next-" in messages else "interactive-ok"
        if "FollowUp-" in messages:
            reply = f"review-{messages.count('FollowUp-')}" if "OriginalReview-" in messages else "missing context"
        background = "KeptBash-" in messages
        if background:
            reply = "resumed-ok" if "<task-notification>" in messages else "waiting"
        msg = dict(id="msg_" + uuid4().hex, role="assistant", type="message",
                   content=[dict(type="text", text=reply)], model=body.get("model"),
                   stop_reason="end_turn", usage=dict(input_tokens=30, output_tokens=4))
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream" if body.get("stream") else "application/json")
        self.end_headers()
        if not body.get("stream"):
            self.wfile.write(json.dumps(msg).encode())
            return
        # A short foreground timeout exercises Claude's own shell lifecycle.
        if ((background or "TimedBash-" in messages) and "toolu_sleep" not in messages
                and any(t.get("name") == "Bash" for t in body.get("tools", []))):
            block = dict(type="tool_use", id="toolu_sleep", name="Bash", input={})
            args = dict(command="sleep 6", run_in_background=True) if background else dict(command="sleep 30", timeout=1000)
            delta = dict(type="input_json_delta", partial_json=json.dumps(args))
            reason = "tool_use"
        else:
            block = dict(type="text", text="")
            delta = dict(type="text_delta", text=reply)
            reason = "end_turn"
        events = [
            ("message_start", dict(message=dict(msg, content=[], stop_reason=None))),
            ("content_block_start", dict(index=0, content_block=block)),
            ("content_block_delta", dict(index=0, delta=delta)),
            ("content_block_stop", dict(index=0)),
            ("message_delta", dict(delta=dict(stop_reason=reason, stop_sequence=None), usage=dict(output_tokens=4))),
            ("message_stop", {}),
        ]
        if "ReverseProbe-" in messages:
            # Keep this actual user turn live across both authorization checks.
            for _ in range(450):
                if (self.server.fixture / "release-reverse").exists():
                    break
                time.sleep(.1)
        else:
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
    # Herdr runs agy in the already trusted checkout with the user's native logs.
    brain = Path(".gemini/antigravity-cli/brain")
    (root / brain).parent.mkdir(parents=True)
    (root / brain).symlink_to(Path.home() / brain, target_is_directory=True)
    # Test-only Claude state: no trust decisions for any real checkout.
    (root / ".claude.json").write_text(json.dumps(dict(
        hasCompletedOnboarding=True, lastOnboardingVersion="2.1.353", theme="dark",
        projects={str(project): dict(hasTrustDialogAccepted=True)},
        customApiKeyResponses=dict(approved=["local-test"]))))
    # Claude can complete a turn with --session-id alone, but only its real
    # SessionStart hook can establish the caller in Herdr. Install it locally.
    subprocess.run(["herdr", "integration", "install", "claude"], cwd=project, check=True, timeout=15,
                   env=dict(PATH=env["PATH"], HOME=str(root), CLAUDE_CONFIG_DIR=str(root),
                            XDG_CONFIG_HOME=str(root / ".config")), capture_output=True)
    settings_path = root / "settings.json"
    settings = json.loads(settings_path.read_text()) if settings_path.exists() else {}
    settings["skipDangerousModePermissionPrompt"] = True
    settings_path.write_text(json.dumps(settings))
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Provider) as server:
        server.fixture = root
        env.update(ANTHROPIC_BASE_URL=f"http://127.0.0.1:{server.server_port}", ANTHROPIC_API_KEY="local-test",
                   CLAUDE_CONFIG_DIR=str(root), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1",
                   DISABLE_AUTOUPDATER="1", HD_CLAUDE_FIXTURE=str(root))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            yield
        finally:
            server.shutdown()


def herdr(*args, **options):
    try:
        result = subprocess.check_output(["herdr", *args], text=True, timeout=15, stderr=subprocess.PIPE, **options)
    except subprocess.CalledProcessError as err:
        detail = ""
        try:
            detail = f" ({json.loads(err.stderr)['error']['code']})"
        except Exception:
            pass
        raise RuntimeError(f"Herdr {args[0]} {args[1]} failed{detail}") from None
    except subprocess.SubprocessError:
        raise RuntimeError(f"Herdr {args[0]} {args[1]} failed") from None
    return json.loads(result)["result"] if result.strip() else {}


def require_goal_session():
    if not any(p.startswith("goal-") for p in Path(os.environ["HERDR_SOCKET_PATH"]).parts):
        raise RuntimeError("isolated GOAL session required")


def session_id(binding):
    value = binding["value"]
    if binding["kind"] == "id":
        return value
    if binding["kind"] == "path":
        path = Path(value)
        if binding["agent"] == "agy":
            return path.parents[2].name  # brain/<session>/.system_generated/logs/transcript_full.jsonl
        if binding["agent"] == "codex":
            return path.stem[-36:]  # rollout-<timestamp>-<uuid>.jsonl
        if binding["agent"] == "claude":
            return path.stem
    raise RuntimeError("unsupported native session binding")


def caller_options(root, cwd, kind, kept):
    """Use the live TUI's pane, not the Pi launcher's PATH shim or request."""
    require_goal_session()
    pane = herdr("pane", "get", kept["pane"])["pane"]
    env = dict(os.environ, HOME=str(root), PWD=str(cwd), HERDR_PANE_ID=pane["pane_id"],
               HERDR_TAB_ID=pane["tab_id"], HERDR_WORKSPACE_ID=pane["workspace_id"])
    options = dict(cwd=cwd, env=env)
    current = herdr("pane", "current", "--current", **options)["pane"]
    binding = current.get("agent_session") or {}
    source = "herdr:" + ("antigravity_cli" if kind == "agy" else kind)
    session = kept["session"]
    if (current["pane_id"] != kept["pane"] or current["cwd"] != str(cwd) or
            binding != pane.get("agent_session") or binding.get("agent") != kind or
            binding.get("source") != source or not session or session_id(binding) != session):
        raise RuntimeError(f"{kind}: current pane does not identify the kept native session")
    print(f"agent={kind} kind={binding['kind']} source={source}", flush=True)

    return options


def native_caller(hd, root, cwd, kind, kept, task):
    options = caller_options(root, cwd, kind, kept)
    binding = herdr("pane", "get", kept["pane"])["pane"]["agent_session"]

    def inventory():
        snapshot = herdr("api", "snapshot")["snapshot"]
        return ({p["pane_id"] for p in snapshot["panes"]}, {t["tab_id"] for t in snapshot["tabs"]})

    before = inventory()

    def run(*args):
        try:
            p = subprocess.run([hd, "run", *args, "--task", task], capture_output=True, text=True,
                               timeout=70, **options)
        except subprocess.TimeoutExpired:
            raise RuntimeError(f"{kind}: nested dispatch timed out") from None
        if inventory() != before or herdr("pane", "get", kept["pane"])["pane"].get("agent_session") != binding:
            raise RuntimeError(f"{kind}: panes, tabs or caller changed")
        return p.returncode, json.loads(p.stdout)

    try:
        code, child = run()
        if (code != 0 or child.get("status") != "result_candidate" or child.get("kind") != kind or
                not child.get("session") or child["session"] == kept["session"] or not child.get("pane") or
                child["pane"] in before[0] or child.get("cleanup") != "closed"):
            raise RuntimeError(f"{kind}: default dispatch or automatic cleanup failed")
        return child
    finally:
        code, denied = run("--kind", "pi")
        if code != 1 or denied.get("reason") != "root_grant_required" or denied.get("pane"):
            raise RuntimeError(f"{kind}: unauthorized Pi dispatch not rejected")


def request_fixture(root, *targets):
    """The isolated test runner is a shell. Simulate only its Pi request, never child/UI facts."""
    require_goal_session()
    directory = root / ("parent-" + uuid4().hex)
    directory.mkdir()
    turn = directory / "request.jsonl"
    turn.write_text(json.dumps(dict(type="message", id=uuid4().hex,
                                    message=dict(role="user", content="Test " + "/".join(targets)))) + "\n")
    session = dict(agent="pi", kind="path", source="herdr:pi", value=str(turn))
    pane = os.environ["HERDR_PANE_ID"]
    original = shlex.quote(shutil.which("herdr"))
    wrapper = directory / "herdr"
    wrapper.write_text(f"""#!/bin/sh
set -eu
if [ "$1 $2" = "pane current" ] || [ "$1 $2 ${{3-}}" = "pane get {pane}" ]; then
    {original} "$@" | {shlex.quote(sys.executable)} -c {shlex.quote(f'''import json, sys
data = json.load(sys.stdin)
pane = data["result"]["pane"]
assert pane["pane_id"] == {pane!r} and not pane.get("agent_session")
pane["agent_session"] = {session!r}
print(json.dumps(data))''')}
else
    exec {original} "$@"
fi
""")
    wrapper.chmod(0o700)
    return dict(os.environ, HOME=str(root), PATH=f"{directory}:{os.environ['PATH']}")


@unittest.skipUnless(os.environ.get("HD_CLAUDE_FIXTURE"), "use tests/skills/agent-delegation/check_herdr_goal.py")
class NativeTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(os.environ["HD_CLAUDE_FIXTURE"])
        self.assertEqual(str(self.root), os.environ["CLAUDE_CONFIG_DIR"])
        self.assertTrue(os.environ["ANTHROPIC_BASE_URL"].startswith("http://127.0.0.1:"))
        self.hd = Path(__file__).resolve().parents[3] / "skills/agent-delegation/scripts/delegate"
        self.options = dict(cwd=self.root / "empty", env=request_fixture(self.root, "claude", "agy"))
        # The scripts under test can live in an isolated worktree. Use an
        # already trusted checkout for live agy; never approve a trust dialog.
        self.agy_cwd = Path(os.environ.get("HD_AGY_CWD", self.hd.parents[3])).resolve()

    def call(self, *args, code=0):
        if args[0] == "run" and "thirdparty" not in args:
            args = ("run", "--user-requested", *args[1:])
        p = subprocess.run([self.hd, *args], text=True, capture_output=True, timeout=50, **self.options)
        answer = json.loads(p.stdout)
        reason = answer.get("reason") if isinstance(answer, dict) else None
        self.assertEqual(p.returncode, code, f"hd {args[0]} failed: {reason}")
        return answer

    def wait(self, ready):
        for _ in range(200):
            if ready():
                return
            time.sleep(.1)
        self.fail("state transition timed out")

    def closed(self, *panes):
        self.wait(lambda: set(panes).isdisjoint(p["pane_id"] for p in herdr("pane", "list")["panes"]))

    def collect_after_visit(self, job, *, stay=False):
        self.assertEqual(job["status"], "submitted")
        parent = os.environ["HERDR_TAB_ID"]
        tab = herdr("pane", "get", job["pane"])["pane"]["tab_id"]
        try:
            herdr("tab", "focus", tab)
            if not stay:
                herdr("tab", "focus", parent)
            self.assertEqual(self.call("wait", job["receipt"])["status"], "ready")
            result = self.call("collect", "--async", job["receipt"])
            self.assertEqual(result["cleanup"], "closed")
            return result
        finally:
            herdr("tab", "focus", parent)

    def test_claude_quota_refusal(self):
        result = self.call("run", "--kind", "claude", "--task", "QuotaProbe-" + uuid4().hex, code=1)
        self.assertEqual((result["status"], result["reason"], result["cleanup"]),
                         ("failed", "quota_exhausted", "closed"))
        self.assertNotIn("private loopback error", json.dumps(result))
        self.closed(result["pane"])

    def test_claude_primary_to_pi(self):
        require_goal_session()
        cwd = self.options["cwd"]
        root = herdr("pane", "current", "--current")["pane"]
        pane = herdr("tab", "create", "--workspace", root["workspace_id"], "--no-focus",
                     "--label", "Reverse caller", "--cwd", str(cwd))["root_pane"]["pane_id"]
        session = str(uuid4())
        try:
            herdr("agent", "start", "reverse-probe", "--kind", "claude", "--pane", pane,
                  "--", "--session-id", session)
            request = "Please ask Pi to acknowledge ReverseProbe-" + uuid4().hex
            herdr("agent", "prompt", pane, request, "--wait", "--until", "working", "--timeout", "8000")
            self.wait(lambda: any(request in p.read_text() for p in
                                  (self.root / "projects").glob("*/" + session + ".jsonl")))
            options = caller_options(self.root, cwd, "claude", dict(pane=pane, session=session))
            task = "Briefly acknowledge the reverse caller probe."
            def invoke(*args):
                p = subprocess.run([self.hd, "run", "--kind", "pi", *args, "--task", task,
                                    "--", "--no-tools", "--no-skills", "--no-mcp", "--thinking", "off"],
                                   capture_output=True, text=True, timeout=90, **options)
                return p.returncode, json.loads(p.stdout)

            code, denial = invoke()
            self.assertEqual((code, denial.get("reason")), (1, "user_request_required"))
            code, child = invoke("--user-requested")
            self.assertEqual(code, 0, child.get("reason"))
            self.assertEqual(child["status"], "result_candidate")
            self.assertEqual(child["cleanup"], "closed")
            self.assertNotEqual(child["pane"], pane)
            self.closed(child["pane"])
            (self.root / "release-reverse").touch()
            herdr("agent", "wait", pane, "--timeout", "10000")
            self.assertEqual(session_id(herdr("agent", "get", pane)["agent"]["agent_session"]), session)
        finally:
            (self.root / "release-reverse").touch()
            herdr("pane", "close", pane)
            self.closed(pane)

    def test_killed_dispatcher_and_replay(self):
        label = "kill-" + uuid4().hex[:8]
        with subprocess.Popen([self.hd, "run", "--user-requested", "--kind", "claude", "--label", label, "--task", label],
                              stdout=subprocess.DEVNULL, start_new_session=True, **self.options) as proc:
            try:
                def working():
                    state = herdr("api", "snapshot")["snapshot"]
                    tabs = {t["tab_id"] for t in state["tabs"] if t["label"] == label}
                    return any(a["tab_id"] in tabs and a.get("agent_session") and
                               any(label in p.read_text() for p in (self.root / "projects").glob("*/*.jsonl"))
                               for a in state["agents"])
                self.wait(working)
            finally:
                if proc.poll() is None:
                    os.killpg(proc.pid, signal.SIGKILL)
        self.wait(lambda: any(p["recovered"] for p in self.call("pending")))
        job = next(p for p in self.call("pending") if p["recovered"])
        self.closed(job["pane"])
        self.assertEqual(self.call("collect", job["receipt"])["result"], "interactive-ok")

    def test_kept_claude_waits_for_background_completion_before_proof(self):
        job = self.call("run", "--async", "--kind", "claude", "--keep", "--task", "KeptBash-" + uuid4().hex)
        pane = job["pane"]
        try:
            result = self.call("collect", job["receipt"])
            self.assertEqual((result["result"], result["cleanup"]), ("resumed-ok", "kept"))
            [log] = (self.root / "projects").glob("*/" + result["session"] + ".jsonl")
            rows = list(map(json.loads, log.read_text().splitlines()))
            self.assertTrue(any(r.get("toolUseResult", {}).get("backgroundTaskId") for r in rows))
            answers = [p["text"] for r in rows if r["type"] == "assistant"
                       for p in r["message"]["content"] if p["type"] == "text"]
            self.assertEqual(answers, ["waiting", "resumed-ok"])
        finally:
            herdr("pane", "close", pane)
            self.closed(pane)

    def test_claude_receipts_select_the_original_session_and_advance_once(self):
        original = "OriginalReview-" + uuid4().hex
        follow = "FollowUp-" + uuid4().hex
        first = self.collect_after_visit(self.call("run", "--async", "--kind", "claude", "--task", original))
        other = self.call("run", "--kind", "claude", "--task", "Independent review")
        self.assertNotEqual(first["session"], other["session"])
        self.closed(first["pane"], other["pane"])
        cmd = ("ask", first["receipt"], "--task", follow)
        original_options = self.options
        try:
            self.options = dict(original_options, cwd=self.root)
            self.assertEqual(self.call(*cmd, code=1)["reason"], "receipt_unavailable")
            self.options = dict(original_options, env=request_fixture(self.root, "claude"))
            self.assertEqual(self.call(*cmd, code=1)["reason"], "receipt_unavailable")
        finally:
            self.options = original_options
        second = self.call(*cmd, "--async")
        self.assertEqual(second["status"], "submitted")
        self.assertEqual(self.call("ask", second["receipt"], "--task", follow, code=1)["reason"], "reply_uncollected")
        second = self.collect_after_visit(second, stay=True)
        self.assertEqual(second["result"], "review-1")
        self.closed(second["pane"])
        self.assertEqual(self.call("ask", first["receipt"], "--task", follow, code=1)["reason"], "receipt_unavailable")
        cmd = [self.hd, "ask", second["receipt"], "--task", follow]
        with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, **self.options) as one:
            two = subprocess.run(cmd, capture_output=True, text=True, timeout=50, **self.options)
            answers = [json.loads(one.communicate(timeout=50)[0]), json.loads(two.stdout)]
        [third] = [a for a in answers if a["status"] == "result_candidate"]
        [blocked] = [a for a in answers if a["status"] == "unconfirmed"]
        self.assertIn(blocked["reason"], ("pane_busy", "receipt_unavailable"))
        self.assertEqual(third["result"], "review-2")
        self.closed(third["pane"])
        chain = [first, second, third]
        self.assertEqual(len({job["receipt"] for job in chain}), 3)
        self.assertEqual({job["session"] for job in chain}, {first["session"]})
        [path] = (self.root / "projects").glob("*/" + first["session"] + ".jsonl")
        rows = list(map(json.loads, path.read_text().splitlines()))
        self.assertEqual([r["message"]["content"] for r in rows if r["type"] == "user"], [original, follow, follow])
        self.assertEqual(len({r["message"]["model"] for r in rows if r["type"] == "assistant"}), 1)
        with path.open("a") as f:
            f.write(json.dumps({"type": "user", "message": {"content": "takeover"}}) + "\n")
        self.assertEqual(self.call("ask", third["receipt"], "--task", follow, code=1)["reason"], "session_changed")
        # Age only the isolated receipt, not the actual machine clock.
        key = sha256(third["receipt"].encode()).hexdigest()
        [pointer] = (self.root / ".agent-delegation").glob(f"*/{key}.resume")
        saved = json.loads(pointer.read_text())
        saved["closedAt"] -= 24 * 60 * 60 * 1000
        pointer.write_text(json.dumps(saved))
        self.assertEqual(self.call("ask", third["receipt"], "--task", follow, code=1)["reason"], "receipt_expired")
        self.call("revoke", "--kind", "claude")
        self.assertEqual(self.call("ask", other["receipt"], "--task", follow, code=1)["reason"], "user_request_required")

    def test_agy_resumes_the_same_conversation_without_keep(self):
        self.options["cwd"] = self.agy_cwd
        marker = uuid4().hex[:10]
        task = f"Remember marker {marker}. No tools. Reply only READY."
        follow = "What marker did I ask you to remember? Reply with only the marker. No tools."
        first = self.collect_after_visit(self.call("run", "--async", "--kind", "agy", "--task", task))
        jobs = [first]
        for _ in range(2):
            self.closed(jobs[-1]["pane"])
            job = self.call("ask", jobs[-1]["receipt"], "--async", "--task", follow)
            result = self.collect_after_visit(job, stay=True)
            self.assertEqual(result["session"], first["session"])
            self.assertEqual(result["cleanup"], "closed")
            self.assertIn(marker, result["result"])
            jobs.append(result)
        self.closed(jobs[-1]["pane"])
        self.assertEqual(len({job["receipt"] for job in jobs}), 3)
        self.verify_agy(first, task, follow, follow)
        rows = list(map(json.loads, self.agy_transcript(first["session"]).read_text().splitlines()))
        self.assertEqual(len({r["model"] for r in rows if r["type"] == "PLANNER_RESPONSE"}), 1)

    def test_interactive_followup_and_explicit_keep(self):
        job = self.call("run", "--kind", "claude", "--keep", "--task", "First prompt")
        pane = job["pane"]
        try:
            self.assertEqual(job["cleanup"], "kept")
            agent = herdr("agent", "get", pane)["agent"]
            self.assertIn(agent["agent_status"], ("idle", "done"))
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
            child = native_caller(self.hd, self.root, self.options["cwd"], "claude", job, "Probe-" + uuid4().hex)
            self.assertEqual(child["result"], "interactive-ok")
        finally:
            herdr("pane", "close", pane)
            self.closed(pane)

    def test_quick_visit_closes_native_tab_and_returns_reply(self):
        task = "Probe-" + uuid4().hex + " 'literal'\n$(touch must-not-run)"
        draft = "draft-" + uuid4().hex[:10]
        job = self.call("run", "--async", "--kind", "claude", "--task", task)
        pane = job["pane"]
        parent = os.environ["HERDR_TAB_ID"]
        try:
            self.wait(lambda: any(json.dumps(task)[1:-1] in p.read_text() for p in
                                  (self.root / "projects").glob("*/*.jsonl")))
            tab = herdr("pane", "get", pane)["pane"]["tab_id"]
            herdr("tab", "focus", tab)
            herdr("pane", "send-text", pane, draft)
            herdr("tab", "focus", parent)
            result = self.call("collect", job["receipt"])
            self.assertEqual((result["result"], result["cleanup"]), ("interactive-ok", "closed"))
            self.assertTrue(herdr("tab", "get", parent)["tab"]["focused"])
            self.assertFalse((self.options["cwd"] / "must-not-run").exists())
            self.closed(pane)
            [log] = (self.root / "projects").glob("*/" + result["session"] + ".jsonl")
            inputs = [r["message"]["content"] for r in map(json.loads, log.read_text().splitlines())
                      if r["type"] == "user"]
            self.assertEqual(inputs, [task])
        finally:
            herdr("tab", "focus", parent)
            if any(p["pane_id"] == pane for p in herdr("pane", "list")["panes"]):
                herdr("pane", "close", pane)
            self.closed(pane)

    def test_timed_out_bash_does_not_strand_claude_tab(self):
        job = self.call("run", "--async", "--kind", "claude", "--task", "TimedBash-" + uuid4().hex)
        try:
            self.closed(job["pane"])
            result = self.call("collect", job["receipt"])
            self.assertEqual((result["result"], result["cleanup"]), ("interactive-ok", "closed"))
            [log] = (self.root / "projects").glob("*/" + result["session"] + ".jsonl")
            rows = list(map(json.loads, log.read_text().splitlines()))
            [outcome] = [p for r in rows if r["type"] == "user" for p in r["message"]["content"]
                         if isinstance(p, dict) and p.get("tool_use_id") == "toolu_sleep"]
            self.assertTrue(outcome["is_error"])
            self.assertIn("timed out", outcome["content"].lower())
        finally:
            if any(p["pane_id"] == job["pane"] for p in herdr("pane", "list")["panes"]):
                herdr("pane", "close", job["pane"])

    def test_wait_budget_does_not_kill_active_work(self):
        scripts = shutil.copytree(self.hd.parent, self.root / "budget")
        config = scripts / "policy.mts"
        budget = "wake ? 120_000 : 360_000"
        self.assertEqual(config.read_text().count(budget), 1)
        config.write_text(config.read_text().replace(budget, "1_000"))
        self.hd = scripts / "delegate"
        job = self.call("run", "--kind", "claude", "--task", "Long job")
        self.assertEqual(job["status"], "submitted")
        receipt = job["receipt"]
        self.assertEqual(self.call("collect", "--async", receipt)["status"], "submitted")
        self.assertEqual(self.call("wait", receipt), {"status": "ready", "receipt": receipt})
        self.closed(job["pane"])
        self.assertEqual(self.call("collect", "--async", receipt)["result"], "interactive-ok")

    def test_tab_rolls_back_before_watcher_registration(self):
        wrapper = self.root / "herdr"
        original = shutil.which("herdr", path=self.options["env"]["PATH"])
        wrapper.write_text("#!/bin/sh\n"
                           'if [ "$1 $2" = "pane process-info" ] && mkdir failed-once 2>/dev/null; then exit 1; fi\n'
                           f'exec {shlex.quote(original)} "$@"\n')
        wrapper.chmod(0o700)
        self.options["env"]["PATH"] = f"{self.root}:{self.options['env']['PATH']}"
        before = {t["tab_id"] for t in herdr("tab", "list")["tabs"]}
        self.call("run", "--kind", "claude", "--task", "Startup failure", code=1)
        self.assertTrue((self.options["cwd"] / "failed-once").is_dir())
        self.assertEqual(before, {t["tab_id"] for t in herdr("tab", "list")["tabs"]})

    def agy_transcript(self, session):
        return (self.root / ".gemini/antigravity-cli/brain" / session
                / ".system_generated/logs/transcript_full.jsonl")

    def verify_agy(self, job, *tasks):
        rows = list(map(json.loads, self.agy_transcript(job["session"]).read_text().splitlines()))
        starts = [i for i, row in enumerate(rows) if row["type"] == "USER_INPUT"]
        self.assertEqual(len(starts), len(tasks))
        for index, (start, end, task) in enumerate(zip(starts, starts[1:] + [len(rows)], tasks, strict=True)):
            self.assertTrue(rows[start]["content"].startswith(f"<USER_REQUEST>\n{task}\n</USER_REQUEST>"))
            answer = rows[end - 1]
            self.assertEqual((answer["type"], answer["status"]), ("PLANNER_RESPONSE", "DONE"))
            self.assertTrue(answer["content"].strip())
            if index == 0:
                self.assertTrue(job["result"] == answer["content"], "agy transcript mismatch")

    def test_agy_visit_closes_tab_and_returns_reply(self):
        self.options["cwd"] = self.agy_cwd
        task = "Do not use tools. Briefly acknowledge probe " + uuid4().hex
        job = self.call("run", "--async", "--kind", "agy", "--task", task)
        pane, parent = job["pane"], os.environ["HERDR_TAB_ID"]
        draft = "Draft-" + uuid4().hex[:8] + "-R"

        def visible():
            return subprocess.check_output(
                ["herdr", "pane", "read", pane, "--source", "visible", "--format", "text"], text=True)

        try:
            self.wait(lambda: herdr("agent", "get", pane)["agent"].get("agent_session"))
            agent = herdr("agent", "get", pane)["agent"]
            session = session_id(agent["agent_session"])
            log = self.agy_transcript(session)
            self.wait(lambda: log.exists() and task in log.read_text())
            herdr("tab", "focus", agent["tab_id"])
            herdr("pane", "send-text", pane, draft)
            herdr("agent", "send-keys", pane, "left")
            self.wait(lambda: draft in visible())
            herdr("tab", "focus", parent)
            self.assertFalse(any(r["type"] == "PLANNER_RESPONSE" and r["status"] == "DONE"
                                 for r in map(json.loads, log.read_text().splitlines())), "missed active turn")

            result = self.call("collect", job["receipt"])
            self.assertEqual((result["session"], result["cleanup"]), (session, "closed"))
            self.verify_agy(result, task)
            self.assertTrue(herdr("tab", "get", parent)["tab"]["focused"])
            self.closed(pane)
        finally:
            herdr("tab", "focus", parent)
            if any(p["pane_id"] == pane for p in herdr("pane", "list")["panes"]):
                herdr("pane", "close", pane)
            self.closed(pane)

    def test_agy_live_handoff_and_cleanup(self):
        self.options["cwd"] = self.agy_cwd

        task = "Do not use tools. Briefly acknowledge probe "
        first = task + uuid4().hex
        job = self.call("run", "--kind", "agy", "--task", first)
        self.assertEqual(job["cleanup"], "closed")
        self.closed(job["pane"])
        self.verify_agy(job, first)
        kept = task + uuid4().hex
        job = self.call("run", "--kind", "agy", "--keep", "--task", kept)
        pane = job["pane"]
        try:
            self.assertEqual(job["cleanup"], "kept")
            agent = herdr("agent", "get", pane)["agent"]
            self.assertIn(agent["agent_status"], ("idle", "done"))
            self.assertEqual(agent["agent"], "agy")
            self.assertEqual(self.call("ask", job["receipt"], "--task", first, code=1)["reason"], "receipt_unavailable")
            self.assertTrue(session_id(agent["agent_session"]) == job["session"], "wrong kept session")
            procs = herdr("pane", "process-info", "--pane", pane)["process_info"]["foreground_processes"]
            cli = next(p for p in procs if p["name"] == "agy")
            self.assertIn("--no-server", cli["argv"])
            self.assertFalse({"-p", "--print", "--prompt"}.intersection(cli["argv"]))
            second = task + uuid4().hex
            herdr("agent", "prompt", pane, second, "--wait", "--until", "working", "--timeout", "8000")
            herdr("agent", "wait", pane, "--timeout", "20000")
            self.verify_agy(job, kept, second)
            nested = task + uuid4().hex
            child = native_caller(self.hd, self.root, self.options["cwd"], "agy", job, nested)
            self.verify_agy(child, nested)
        finally:
            herdr("pane", "close", pane)
            self.closed(pane)

    def test_transient_observation_failure_does_not_interrupt_work(self):
        scripts = shutil.copytree(self.hd.parent, self.root / "lookup")
        native = scripts / "native.mts"
        line = "current = await verify(pid);"
        self.assertEqual(native.read_text().count(line), 1)
        native.write_text(native.read_text().replace(line, """
          if (!failures && !settled && !(await import('node:fs')).existsSync('missed')) {
            (await import('node:fs')).writeFileSync('missed', pane);
            throw Error('herdr_failed');
          }
        """ + line))
        self.hd = scripts / "delegate"
        job = self.call("run", "--kind", "claude", "--task", "Transient lookup")
        self.assertEqual((self.options["cwd"] / "missed").read_text(), job["pane"])
        self.assertEqual(job["result"], "interactive-ok")
        self.closed(job["pane"])

    def test_client_exits_after_proof(self):
        scripts = shutil.copytree(self.hd.parent, self.root / "after-proof")
        native = scripts / "native.mts"
        line = "saveProof(ref, turn.text, turn.end, turn.followUp ? 'user_active' : undefined);"
        self.assertIn(line, native.read_text())
        native.write_text(native.read_text().replace(line, line + """
          (await import('node:fs')).writeFileSync('verified', pane);
          await sleep(2000);
        """))
        self.hd = scripts / "delegate"
        job = self.call("run", "--async", "--kind", "claude", "--task", "Exit after answer")
        verified = self.options["cwd"] / "verified"
        self.wait(verified.exists)
        self.assertEqual(verified.read_text(), job["pane"])
        info = herdr("pane", "process-info", "--pane", job["pane"])["process_info"]
        cli = next(p for p in info["foreground_processes"] if p["name"] == "claude")
        os.kill(cli["pid"], signal.SIGKILL)
        self.closed(job["pane"])
        self.assertEqual(self.call("collect", job["receipt"])["result"], "interactive-ok")

    def test_client_crash_releases_tab(self):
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
        before = {t["tab_id"] for t in herdr("tab", "list")["tabs"]}
        result = self.call("run", "--kind", "thirdparty", "--task", "Do not launch", code=1)
        self.assertEqual(result["reason"], "interactive_adapter_required")
        self.assertEqual(before, {t["tab_id"] for t in herdr("tab", "list")["tabs"]})

    def test_z_changed_transcript_after_closure(self):
        job = self.call("run", "--async", "--kind", "claude", "--task", "Integrity test")
        self.closed(job["pane"])
        self.wait(lambda: any(p["receipt"] == job["receipt"] and p["recovered"] for p in self.call("pending")))
        path = next(p for p in (self.root / "projects").glob("*/*.jsonl") if "Integrity test" in p.read_text())
        path.write_text(path.read_text().replace("interactive-ok", "changed"))
        self.assertEqual(self.call("collect", job["receipt"], code=1)["status"], "unconfirmed")
