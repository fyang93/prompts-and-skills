"""Opt-in: HD_LIVE_TEST=1 in a trusted local Herdr project with Pi auth/integration.

HD_TEST_DELEGATE can point to another revision. Auto-close checks observe Herdr
directly: collecting before the pane is gone would mask a cleanup regression.
"""

import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import time
import unittest
from uuid import uuid4


DELEGATE = os.environ.get("HD_TEST_DELEGATE", str(
    Path(__file__).resolve().parents[1] / "skills/herdr-delegation/scripts/herdr-delegate"
))
PI_ARGS = ["--", "--no-tools", "--no-skills", "--no-mcp", "--thinking", "off"]


def snapshot():
    return json.loads(subprocess.check_output(["herdr", "api", "snapshot"]))["result"]["snapshot"]


@unittest.skipUnless(os.environ.get("HD_LIVE_TEST") == "1", "requires live Herdr and Pi")
class HerdrDelegationTests(unittest.TestCase):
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
        label = "重复审查"
        markers = ["NAME-TEST-ALPHA", "NAME-TEST-BETA", "NAME-TEST-DEFAULT"]
        jobs = self.call(
            "batch", "--async", "--keep",
            "--label", label, f"Reply with only {markers[0]}.",
            "--label", label, f"Reply with only {markers[1]}.",
            *PI_ARGS,
        )
        jobs.append(self.call(
            "run", "--async", "--keep", "--task", f"Reply with only {markers[2]}.", *PI_ARGS,
        ))
        receipts = [job["receipt"] for job in jobs]
        results = self.call("collect", "--keep", *receipts)
        try:
            self.assertEqual([job["status"] for job in jobs], ["submitted"] * 3)
            self.assertEqual(len(set(receipts)), 3)
            self.assertEqual([result["receipt"] for result in results], receipts)
            self.assertEqual([result["result"].strip() for result in results], markers)
            state = snapshot()
            agents = {agent["pane_id"]: agent for agent in state["agents"]}
            tabs = {tab["tab_id"]: tab["label"] for tab in state["tabs"]}
            launched = [agents[job["pane"]] for job in jobs]
            titles = [tabs[agent["tab_id"]] for agent in launched]
            self.assertEqual(titles[:2], [label, label])
            self.assertRegex(titles[2], r"^Pi task [0-9a-f]{8}$")
            self.assertTrue(all(a["name"].startswith("pi-task-") for a in launched))
            follow = self.call("ask", receipts[0], "--keep", "--task", "Reply only SECOND-TURN.")
            receipts[0] = follow["receipt"]
            self.assertEqual(follow["pane"], jobs[0]["pane"])
            self.assertEqual(follow["result"].strip(), "SECOND-TURN")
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

    def test_async_closes_before_collect_even_when_cancelled(self):
        good, cancelled = self.call(
            "batch", "--async", "--label", "Auto", "Reply only AUTO.",
            "--label", "Cancel", "List the first 500 integers and their squares.", *PI_ARGS,
        )
        subprocess.check_output(["herdr", "agent", "send-keys", cancelled["pane"], "esc"])
        self.wait_closed(good["pane"], cancelled["pane"])
        results = self.call("collect", good["receipt"], cancelled["receipt"], code=1)
        self.assertEqual(results[0]["result"].strip(), "AUTO")
        self.assertEqual(results[1]["status"], "unconfirmed")
        self.assertNotIn("result", results[1])

    def test_unreadable_answer_does_not_leave_a_pane(self):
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
                scripts / "herdr-delegate", "run", "--async", "--task", "Reply only TEST.", *PI_ARGS,
            ], timeout=60))
            self.wait_closed(job["pane"])
            result = self.call("collect", job["receipt"], code=1)
            self.assertEqual(result["status"], "unconfirmed")
            self.assertEqual(result["cleanup"], "recovered")
            self.assertNotIn("result", result)

    def kill_dispatcher(self, working):
        name = "probe-" + uuid4().hex[:12]
        with subprocess.Popen(
            [DELEGATE, "run", "--name", name, "--task", "Reply only RECOVERED.", *PI_ARGS],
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
        self.assertEqual(self.call("collect", receipt)["result"].strip(), "RECOVERED")

    def test_new_project_does_not_prompt_or_load_untrusted_extensions(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp) / ".pi/extensions"
            directory.mkdir(parents=True)
            (directory / "probe.ts").write_text(
                "import { writeFileSync } from 'node:fs';\n"
                "export default function() { writeFileSync('loaded', 'yes'); }\n"
            )
            job = json.loads(subprocess.check_output([
                DELEGATE, "run", "--task", "Reply only FRESH.", *PI_ARGS,
            ], cwd=tmp, timeout=90, env={**os.environ, "PI_CODING_AGENT_DIR": tmp}))
            self.wait_closed(job["pane"])
            self.assertEqual(job["result"].strip(), "FRESH")
            self.assertFalse((Path(tmp) / "loaded").exists())

    def test_sync_closes_without_followup(self):
        result = self.call("run", "--task", "Reply only SYNC.", *PI_ARGS)
        self.wait_closed(result["pane"])
        self.assertEqual(result["cleanup"], "closed")
        self.assertEqual(result["result"].strip(), "SYNC")


if __name__ == "__main__":
    unittest.main()
