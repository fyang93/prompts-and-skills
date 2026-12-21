"""Opt-in: run with HD_LIVE_TEST=1 from a trusted project in local Herdr.

Requires working Pi auth and the Herdr Pi integration. Runs three short turns.
An optional HD_TEST_DELEGATE path lets the same probe check another revision.
"""

import json
import os
from pathlib import Path
import subprocess
import unittest


DELEGATE = (
    Path(__file__).resolve().parents[1] / "skills/herdr-delegation/scripts/herdr-delegate"
)


@unittest.skipUnless(os.environ.get("HD_LIVE_TEST") == "1", "requires live Herdr and Pi")
class HerdrDelegationTests(unittest.TestCase):
    def test_public_names_and_independent_receipts(self):
        delegate = os.environ.get("HD_TEST_DELEGATE", str(DELEGATE))
        pi_args = ["--", "--no-tools", "--no-skills", "--no-mcp", "--thinking", "off"]
        label = "重复审查"
        markers = ["NAME-TEST-ALPHA", "NAME-TEST-BETA", "NAME-TEST-DEFAULT"]

        def call(*args):
            proc = subprocess.run(args, capture_output=True, text=True, timeout=150)
            self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
            return json.loads(proc.stdout)

        jobs = call(
            delegate, "batch", "--async",
            "--label", label, f"Reply with only {markers[0]}.",
            "--label", label, f"Reply with only {markers[1]}.",
            *pi_args,
        )
        jobs.append(call(
            delegate, "run", "--async", "--task", f"Reply with only {markers[2]}.",
            *pi_args,
        ))
        snapshot = call("herdr", "api", "snapshot")["result"]["snapshot"]
        receipts = [job["receipt"] for job in jobs]
        results = call(delegate, "collect", *receipts)

        self.assertEqual([job["status"] for job in jobs], ["submitted"] * 3)
        self.assertEqual(len(set(receipts)), 3)
        self.assertEqual([result["receipt"] for result in results], receipts)
        self.assertEqual([result["result"].strip() for result in results], markers)

        agents = {agent["pane_id"]: agent for agent in snapshot["agents"]}
        tabs = {tab["tab_id"]: tab["label"] for tab in snapshot["tabs"]}
        for job, expected in zip(jobs, [label, label, "pi"], strict=True):
            agent = agents[job["pane"]]
            # Herdr's default Agent row prefers display metadata over its live name.
            with self.subTest(pane=job["pane"]):
                self.assertEqual(tabs[agent["tab_id"]], expected)
                self.assertEqual(
                    agent.get("display_agent") or agent.get("name") or agent.get("agent"),
                    expected,
                )


if __name__ == "__main__":
    unittest.main()
