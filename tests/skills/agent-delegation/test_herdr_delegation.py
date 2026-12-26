"""Opt-in: HD_LIVE_TEST=1 in a trusted local Herdr project with Pi auth/integration.

HD_TEST_DELEGATE can point to another revision. Auto-close checks observe Herdr
directly: collecting before the pane is gone would mask a cleanup regression.
"""

from hashlib import sha256
import json
import os
from pathlib import Path
import shlex
import shutil
import signal
import subprocess
import tempfile
import time
import unittest
from uuid import uuid4


DELEGATE = os.environ.get("HD_TEST_DELEGATE", str(
    Path(__file__).resolve().parents[3] / "skills/agent-delegation/scripts/delegate"
))
PI_ARGS = ["--", "--no-tools", "--no-skills", "--no-mcp", "--thinking", "off"]


def snapshot():
    return json.loads(subprocess.check_output(["herdr", "api", "snapshot"]))["result"]["snapshot"]


def pi_delivery(result, task, session):
    """Check the request binding even after closure; compare live turns to Herdr's own session."""
    if result["status"] != "result_candidate" or not result["result"].strip():
        raise AssertionError("missing Pi delivery")
    _, kind, anchor, *_ = result["receipt"].split(".")
    offset, digest = anchor.removeprefix("p").split("-")
    if kind != "pi" or digest != sha256(task.encode()).hexdigest()[:24]:
        raise AssertionError("receipt for another request")
    if session["source"] != "herdr:pi" or session["kind"] != "path":
        raise AssertionError("missing Herdr Pi session")
    with Path(session["value"]).open("rb") as stream:
        stream.seek(int(offset))
        messages = [r["message"] for r in map(json.loads, stream) if r["type"] == "message"]
    # These probes have no tools or manual input. No expected answer text.
    turns = [m for m in messages if m["role"] == "user" or
             (m["role"] == "assistant" and m.get("stopReason") == "stop")]
    if [m["role"] for m in turns] != ["user", "assistant"]:
        raise AssertionError("missing or ambiguous Pi turn")

    def text(message):
        body = message["content"]
        return body if isinstance(body, str) else "".join(p["text"] for p in body if p["type"] == "text")

    if text(turns[0]) != task or text(turns[1]) != result["result"]:
        raise AssertionError("delivery differs from native Pi turn")


class EvidenceTests(unittest.TestCase):
    def test_delivery_checks_the_native_turn_not_the_wording(self):
        task = "probe"
        prefix = b'{"type":"session"}\n'
        receipt = f'name.pi.p{len(prefix)}-{sha256(task.encode()).hexdigest()[:24]}.binding'
        answer = " **Received.**\n收到。\n"
        result = dict(status="result_candidate", receipt=receipt, result=answer)
        rows = [dict(role="user", content=task), dict(role="assistant", stopReason="stop",
                content=[dict(type="thinking", thinking="private"), dict(type="text", text=answer)])]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "turn.jsonl"
            session = dict(source="herdr:pi", kind="path", value=str(path))

            def record(*messages):
                path.write_bytes(prefix + b"".join((json.dumps(dict(type="message", message=m)) + "\n").encode()
                                                   for m in messages))

            record(*rows)
            pi_delivery(result, task, session)
            for changed in ("", answer.strip(), "Received", "other reply"):
                with self.assertRaises(AssertionError):
                    pi_delivery(dict(result, result=changed), task, session)
            for bad in (rows[:1], rows * 2, [dict(rows[0], content="other"), rows[1]]):
                record(*bad)
                with self.assertRaises(AssertionError):
                    pi_delivery(result, task, session)

    def test_failure_does_not_hide_independent_checks(self):
        from check_herdr_goal import independent
        from contextlib import redirect_stdout
        from io import StringIO

        ran = []

        def fail(reason):
            ran.append(reason)
            raise RuntimeError(reason)

        with redirect_stdout(StringIO()), self.assertRaises(ExceptionGroup) as errors:
            independent(interaction=lambda: fail("turn"), residue=lambda: fail("leak"),
                        originals_intact=lambda: ran.append("originals"))
        self.assertEqual(ran, ["turn", "leak", "originals"])
        self.assertEqual([str(e) for e in errors.exception.exceptions], ["turn", "leak"])


@unittest.skipUnless(os.environ.get("HD_LIVE_TEST") == "1", "requires live Herdr and Pi")
class HerdrDelegationTests(unittest.TestCase):
    def setUp(self):
        # The integration runner is a shell; supply a Pi parent only for this fixture.
        # Preserve real child evidence before automatic closure.
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.trace = Path(directory.name)
        from test_herdr_native import request_fixture
        fixture = request_fixture(self.trace, "pi") if os.environ.get("HD_CLAUDE_FIXTURE") else os.environ
        real = shlex.quote(shutil.which("herdr", path=fixture["PATH"]))
        shim = self.trace / "herdr"
        shim.write_text(f"""#!/bin/sh
set -eu
if [ "$1 $2" = "pane close" ] && [ -e {shlex.quote(directory.name)}/deny-close ]; then
    exit 1
fi
if [ "$1 $2" = "agent get" ]; then
    reply=$({real} "$@")
    printf '%s\\n' "$reply" > "$(mktemp {shlex.quote(directory.name)}/get.XXXXXXXX)"
    printf '%s\\n' "$reply"
else
    exec {real} "$@"
fi
""")
        shim.chmod(0o700)
        original = os.environ["PATH"]
        self.original_path = original
        self.addCleanup(os.environ.__setitem__, "PATH", original)
        os.environ["PATH"] = f"{self.trace}:{original}"

    def closed_delivery(self, result, task):
        agents = [json.loads(path.read_bytes())["result"]["agent"] for path in self.trace.glob("get.*")]
        sessions = {a["agent_session"]["value"]: a["agent_session"] for a in agents
                    if a["pane_id"] == result["pane"] and a.get("name") == result["receipt"].split(".")[0]}
        self.assertEqual(len(sessions), 1)
        session = next(iter(sessions.values()))
        pi_delivery(result, task, session)
        return Path(session["value"])

    def call(self, *args, code=0):
        proc = subprocess.run([DELEGATE, *args], capture_output=True, text=True, timeout=150)
        self.assertEqual(proc.returncode, code, proc.stdout + proc.stderr)
        return json.loads(proc.stdout)

    def wait_for(self, observe):
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            if result := observe():
                return result
            time.sleep(0.1)
        self.fail("Herdr did not reach the expected state")

    def wait_closed(self, *panes):
        self.wait_for(lambda: set(panes).isdisjoint(p["pane_id"] for p in snapshot()["panes"]))
        self.assertIn(os.environ["HERDR_PANE_ID"], {p["pane_id"] for p in snapshot()["panes"]})

    def test_public_names_and_explicit_keep(self):
        def order(state):
            return [(tab["tab_id"], tab["focused"]) for tab in state["tabs"]
                    if tab["workspace_id"] == os.environ["HERDR_WORKSPACE_ID"]]

        original = order(snapshot())
        label = "重复审查"
        tasks = [f"Briefly acknowledge probe {uuid4().hex}." for _ in range(3)]
        jobs = self.call(
            "batch", "--async", "--keep",
            "--label", label, tasks[0],
            "--label", label, tasks[1],
            *PI_ARGS,
        )
        jobs.append(self.call(
            "run", "--async", "--keep", "--task", tasks[2], *PI_ARGS,
        ))
        receipts = [job["receipt"] for job in jobs]
        try:
            results = self.call("collect", "--keep", *receipts)
            self.assertEqual([job["status"] for job in jobs], ["submitted"] * 3)
            self.assertEqual(len(set(receipts)), 3)
            self.assertEqual([result["receipt"] for result in results], receipts)
            state = snapshot()
            agents = {agent["pane_id"]: agent for agent in state["agents"]}
            tabs = {tab["tab_id"]: tab["label"] for tab in state["tabs"]}
            launched = [agents[job["pane"]] for job in jobs]
            current = order(state)
            self.assertEqual(current[:len(original)], original)
            self.assertCountEqual(current[len(original):], [(a["tab_id"], False) for a in launched])
            self.assertEqual(current[-1][0], launched[-1]["tab_id"])
            self.assertEqual(len({a["agent_session"]["value"] for a in launched}), len(jobs))
            for result, task, agent in zip(results, tasks, launched, strict=True):
                self.assertEqual(result["pane"], agent["pane_id"])
                pi_delivery(result, task, agent["agent_session"])
            titles = [tabs[agent["tab_id"]] for agent in launched]
            self.assertEqual(titles[:2], [label, label])
            self.assertRegex(titles[2], r"^Pi task [0-9a-f]{8}$")
            self.assertTrue(all(a["name"].startswith("pi-task-") for a in launched))
            second = f"Briefly acknowledge follow-up {uuid4().hex}."
            follow = self.call("ask", receipts[0], "--keep", "--task", second)
            receipts[0] = follow["receipt"]
            self.assertEqual(follow["pane"], jobs[0]["pane"])
            pi_delivery(follow, second, launched[0]["agent_session"])
            updated = {a["pane_id"]: a for a in snapshot()["agents"]}
            self.assertEqual(updated[follow["pane"]]["agent_session"], launched[0]["agent_session"])
            self.assertEqual([agent["display_agent"] for agent in launched], ["pi"] * 3)
            # A launch rejected before its first turn must clean up only its
            # new tab, not the already-running agent with the same name.
            failed = self.call("run", "--name", launched[0]["name"], "--task", "Unused", *PI_ARGS, code=1)
            self.assertNotIn(failed["pane"], agents)
            self.wait_closed(failed["pane"])
        finally:
            for receipt in receipts:
                with self.subTest(receipt=receipt):
                    self.call("close", receipt)

    def test_preserve_parent_and_child_drafts(self):
        from delegation_drafts import check_drafts
        from test_herdr_native import herdr

        # Use a real Pi as the nested caller, without the root's session shim.
        outer = self.call("run", "--keep", "--task", "Briefly acknowledge the outer probe.", *PI_ARGS)
        parent = outer["pane"]
        tab = herdr("pane", "get", parent)["pane"]["tab_id"]
        env = dict(os.environ, HERDR_PANE_ID=parent, HERDR_TAB_ID=tab, PATH=self.original_path)

        def call(*args, code=0):
            proc = subprocess.run([DELEGATE, *args, *(PI_ARGS if args[0] == "run" else [])],
                                  env=env, text=True, capture_output=True, timeout=120)
            self.assertEqual(proc.returncode, code, proc.stdout + proc.stderr)
            return json.loads(proc.stdout)

        def screen(pane):
            return subprocess.check_output(["herdr", "pane", "read", pane, "--source", "visible", "--format", "text"],
                                           text=True)

        def focused():
            return next(p["pane_id"] for p in snapshot()["panes"] if p["focused"])

        try:
            herdr("tab", "focus", tab)
            task = "Briefly acknowledge follow-up " + uuid4().hex
            follow = check_drafts(parent, call, lambda p, t: herdr("pane", "send-text", p, t),
                                  lambda p, k: herdr("agent", "send-keys", p, k), screen, focused, task)
            self.assertTrue(follow["result"].strip())
            self.assertEqual(call("pending"), [])
        finally:
            herdr("tab", "focus", os.environ["HERDR_TAB_ID"])
            self.call("close", outer["receipt"])

    def test_cancel_running_pi_by_receipt(self):
        job = self.call("run", "--async", "--task", "List the first 500 integers and their squares.", *PI_ARGS)
        receipt = job["receipt"]
        result = self.call("cancel", receipt)
        self.assertEqual(result, dict(status="cancelled", receipt=receipt, pane=job["pane"], cleanup="closed"))
        self.wait_closed(job["pane"])
        self.assertNotIn(receipt, [row["receipt"] for row in self.call("pending")])
        self.assertEqual(self.call("wait", receipt), result)
        self.assertEqual(self.call("collect", receipt), result)

    def test_async_closes_before_collect_even_when_cancelled(self):
        task = "Briefly acknowledge the automatic close probe."
        good, cancelled = self.call(
            "batch", "--async", "--label", "Auto", task,
            "--label", "Cancel", "List the first 500 integers and their squares.", *PI_ARGS,
        )
        subprocess.check_output(["herdr", "agent", "send-keys", cancelled["pane"], "esc"])
        self.wait_closed(good["pane"], cancelled["pane"])
        results = self.call("collect", good["receipt"], cancelled["receipt"], code=1)
        self.assertEqual(results[0]["receipt"], good["receipt"])
        self.closed_delivery(results[0], task)
        self.assertEqual(results[1]["status"], "unconfirmed")
        self.assertNotIn("result", results[1])

    def test_unreadable_answer_keeps_the_pane_until_explicit_close(self):
        # Fault-inject only the decoder in a private installation; no edits to
        # real sessions and no test-only flags in the production launcher.
        with tempfile.TemporaryDirectory() as tmp:
            scripts = shutil.copytree(Path(DELEGATE).parent, Path(tmp) / "scripts")
            reader = scripts / "pi-reply.mts"
            reader.rename(scripts / "original.mts")
            reader.write_text(
                "export * from './original.mts';\n"
                "export async function piReply() { throw Error('pi_turn_unconfirmed'); }\n"
            )
            job = json.loads(subprocess.check_output([
                scripts / "delegate", "run", "--async", "--task", "Briefly acknowledge the decoder probe.", *PI_ARGS,
            ], timeout=60))
            try:
                result = self.call("collect", job["receipt"], code=1)
                self.assertEqual(result["status"], "unconfirmed")
                self.assertEqual(result["reason"], "reply_unverified")
                self.assertEqual(result["cleanup"], "kept")
                self.assertNotIn("result", result)
                self.assertIn(job["pane"], {p["pane_id"] for p in snapshot()["panes"]})
                self.assertIn(job["receipt"], [row["receipt"] for row in self.call("pending")])
            finally:
                self.call("close", job["receipt"])
            self.wait_closed(job["pane"])

    recovery_task = "Briefly acknowledge the recovery probe."

    def kill_dispatcher(self, working):
        name = "probe-" + uuid4().hex[:12]
        with subprocess.Popen(
            [DELEGATE, "run", "--name", name, "--task", self.recovery_task, *PI_ARGS],
            start_new_session=True, stdout=subprocess.DEVNULL,
            env={k: v for k, v in os.environ.items() if working or k != "HERDR_WORKSPACE_ID"},
        ) as proc:
            try:
                pane = self.wait_for(lambda: next((a["pane_id"] for a in snapshot()["agents"]
                    if a.get("name") == name and (not working or a["agent_status"] == "working")), None))
            finally:
                if proc.poll() is None:
                    os.killpg(proc.pid, signal.SIGKILL)
        self.wait_closed(pane)
        return pane

    def test_killed_during_startup(self):
        self.kill_dispatcher(working=False)

    def test_sync_dispatcher_killed(self):
        pane = self.kill_dispatcher(working=True)
        receipt = next(job["receipt"] for job in self.call("pending") if job["pane"] == pane)
        self.closed_delivery(self.call("collect", receipt), self.recovery_task)

    def test_new_project_does_not_prompt_or_load_untrusted_extensions(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp) / ".pi/extensions"
            directory.mkdir(parents=True)
            (directory / "probe.ts").write_text(
                "import { writeFileSync } from 'node:fs';\n"
                "export default function() { writeFileSync('loaded', 'yes'); }\n"
            )
            task = "Briefly acknowledge the new project probe."
            job = json.loads(subprocess.check_output([
                DELEGATE, "run", "--task", task, *PI_ARGS,
            ], cwd=tmp, timeout=90, env={**os.environ, "PI_CODING_AGENT_DIR": tmp}))
            self.wait_closed(job["pane"])
            self.closed_delivery(job, task)
            self.assertFalse((Path(tmp) / "loaded").exists())

    def test_pi_crash_releases_tab(self):
        job = self.call("run", "--async", "--task", "List the first 500 squares.", *PI_ARGS)
        pane = job["pane"]
        info = json.loads(subprocess.check_output(
            ["herdr", "pane", "process-info", "--pane", pane]))["result"]["process_info"]
        pi = next(p for p in info["foreground_processes"]
                  if p["name"] == "pi" and p["pid"] == info["foreground_process_group_id"])
        os.kill(pi["pid"], signal.SIGKILL)
        self.wait_closed(pane)
        result = self.call("collect", job["receipt"], code=1)
        self.assertEqual(result["cleanup"], "recovered")
        self.assertNotIn("result", result)

    def test_unconfirmed_close_keeps_receipt_and_fails(self):
        deny = self.trace / "deny-close"
        deny.touch()
        task = "Briefly acknowledge the cleanup failure probe."
        result = self.call("run", "--task", task, *PI_ARGS, code=1)
        try:
            self.assertEqual(result["status"], "unconfirmed")
            self.assertEqual(result["reason"], "close_unconfirmed")
            self.assertEqual(result["cleanup"], "unconfirmed")
            self.assertTrue(result["result"])
            self.assertIn(result["receipt"], [row["receipt"] for row in self.call("pending")])
            self.assertEqual(self.call("collect", result["receipt"], code=1), result)
        finally:
            deny.unlink()
            # This pane was deliberately made impossible to close. Verify ownership
            # before releasing this one test fixture, never a sibling.
            pane = result["pane"]
            a = next(a for a in snapshot()["agents"] if a["pane_id"] == pane)
            self.assertEqual(a["name"], result["receipt"].split(".")[0])
            subprocess.check_call(["herdr", "pane", "close", pane])
            self.wait_closed(pane)

    def test_resume_after_auto_close(self):
        key = uuid4().hex[:12]
        task = f"Remember code {key}. Ask me for a color. Once I answer, repeat the code and color."
        first = self.call("run", "--task", task, "--thinking", "high", "--", "--no-tools", "--no-skills", "--no-mcp")
        self.wait_closed(first["pane"])
        path = self.closed_delivery(first, task)
        self.assertEqual(first["cleanup"], "closed")
        self.assertEqual(self.call("pending"), [])
        follow = self.call("ask", first["receipt"], "--task", "blue")
        self.wait_closed(follow["pane"])
        self.assertEqual(follow["cleanup"], "closed")
        self.assertNotEqual(first["pane"], follow["pane"])
        self.assertEqual(path, self.closed_delivery(follow, "blue"))
        self.assertIn(key, follow["result"])
        self.assertIn("blue", follow["result"].lower())
        events = [json.loads(line) for line in path.read_text().splitlines()]
        self.assertEqual(len([e for e in events if e["type"] == "session"]), 1)
        replies = [e["message"] for e in events if e.get("message", {}).get("role") == "assistant"]
        self.assertEqual(len(replies), 2)
        self.assertEqual(len({(m["provider"], m["model"]) for m in replies}), 1)
        self.assertEqual({e["thinkingLevel"] for e in events if e["type"] == "thinking_level_change"}, {"high"})
        self.assertEqual(self.call("ask", first["receipt"], "--task", "again", code=1)["reason"], "receipt_unavailable")

    def test_sync_closes_without_followup(self):
        task = "Briefly acknowledge the synchronous probe."
        result = self.call("run", "--task", task, *PI_ARGS)
        self.wait_closed(result["pane"])
        self.assertEqual(result["cleanup"], "closed")
        self.closed_delivery(result, task)


if __name__ == "__main__":
    unittest.main()
