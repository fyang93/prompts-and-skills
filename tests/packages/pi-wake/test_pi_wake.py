"""Unit tests for the pi-wake file-based CLI."""

from __future__ import annotations

import json
import os
import re
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "packages/pi-wake/skills/pi-wake/scripts/pi-wake"


class PiWakeTests(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.cache = self.home / "cache"
        self.base = self.cache / "pi-wake"
        self.env = {
            "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
            "HOME": str(self.home),
            "XDG_CACHE_HOME": str(self.cache),
            "PI_WAKE_SESSION_ID": "session_a",
        }

    def run_cli(self, *args, env=None, expect_ok=True):
        merged = dict(self.env)
        if env:
            for key, value in env.items():
                if value is None:
                    merged.pop(key, None)
                else:
                    merged[key] = value
        result = subprocess.run(
            [sys.executable, str(SCRIPT), *args],
            env=merged,
            text=True,
            capture_output=True,
            timeout=10,
        )
        self.assertTrue(result.stdout.strip(), result.stderr)
        payload = json.loads(result.stdout)
        if expect_ok:
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        else:
            self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        return payload

    def test_pi_scheduling_requires_listener_for_current_session(self):
        env = dict(PI_CODING_AGENT="true", PI_SESSION_ID="session_a")
        for marker, target in [(None, "session_a"), ("other", "session_a"), ("session_a", "other")]:
            env.update(PI_WAKE_ACTIVE_SESSION=marker, PI_WAKE_SESSION_ID=target)
            for command in ("after", "every"):
                result = self.run_cli(command, "10", env=env, expect_ok=False)
                self.assertIn("/reload", result["error"])
                self.assertFalse(self.base.exists())
        env.update(PI_WAKE_SESSION_ID="session_a")
        job = self.run_cli("after", "10", env=env)["job"]
        env.update(PI_WAKE_ACTIVE_SESSION=None)
        self.assertEqual(self.run_cli("list", env=env)["jobs"], [job])
        self.run_cli("cancel", job["id"], env=env)

    def test_after_creates_job_file(self):
        before = int(time.time() * 1000)
        payload = self.run_cli("after", "1.5", "--label", "remind_me")
        after = int(time.time() * 1000)
        self.assertTrue(payload["ok"])
        job = payload["job"]
        self.assertRegex(job["id"], r"^[0-9a-f]{16}$")
        self.assertEqual(job["label"], "remind_me")
        self.assertEqual(job["interval"], 0)
        self.assertGreaterEqual(job["due"], before + 1400)
        self.assertLessEqual(job["due"], after + 1600)
        path = self.base / "jobs" / "session_a" / (job["id"] + ".json")
        self.assertTrue(path.is_file())
        self.assertEqual(json.loads(path.read_text()), job)
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(path.parent.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE((self.base / "jobs").stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(self.base.stat().st_mode), 0o700)

    def test_after_default_label_and_fractional_seconds(self):
        payload = self.run_cli("after", "0.25")
        self.assertEqual(payload["job"]["label"], "timer")
        self.assertEqual(payload["job"]["interval"], 0)

    def test_every_creates_repeating_job(self):
        before = int(time.time() * 1000)
        payload = self.run_cli("every", "1.25", "--label", "poll")
        after = int(time.time() * 1000)
        job = payload["job"]
        self.assertEqual(job["label"], "poll")
        self.assertEqual(job["interval"], 1250)
        self.assertGreaterEqual(job["due"], before + 1200)
        self.assertLessEqual(job["due"], after + 1300)
        path = self.base / "jobs" / "session_a" / (job["id"] + ".json")
        self.assertEqual(json.loads(path.read_text()), job)

    def test_unacknowledged_timer_ignores_file_mtime(self):
        job = self.run_cli("every", "60")["job"]
        path = self.base / "jobs" / "session_a" / (job["id"] + ".json")
        os.utime(path, (job["due"] / 1000 + 1,) * 2)
        self.assertEqual(self.run_cli("list")["jobs"], [job])
        path.with_suffix(".json.ack").write_text(str(job["due"]))
        self.assertEqual(self.run_cli("list")["jobs"][0]["due"], job["due"] + job["interval"])

    def test_every_requires_at_least_one_second(self):
        payload = self.run_cli("every", "0.999", expect_ok=False)
        self.assertFalse(payload["ok"])
        self.assertIn("error", payload)
        job_dir = self.base / "jobs" / "session_a"
        self.assertFalse(job_dir.exists())

    def test_rejects_non_positive_and_non_finite_seconds(self):
        for value in ["0", "-1", "nan", "inf", "-inf", "abc", "1e999"]:
            with self.subTest(value=value):
                payload = self.run_cli("after", value, expect_ok=False)
                self.assertFalse(payload["ok"])
                payload = self.run_cli("every", value, expect_ok=False)
                self.assertFalse(payload["ok"])

    def test_rejects_invalid_labels(self):
        for label in ["", "has space", "a/b", "x" * 65, "é", "a.b"]:
            with self.subTest(label=label):
                payload = self.run_cli("after", "2", "--label", label, expect_ok=False)
                self.assertFalse(payload["ok"])

    def test_list_returns_session_jobs_sorted(self):
        first = self.run_cli("after", "30", "--label", "later")["job"]
        second = self.run_cli("after", "1", "--label", "soon")["job"]
        payload = self.run_cli("list")
        self.assertEqual(payload, {"ok": True, "jobs": [second, first]})

    def test_list_empty_when_no_directory(self):
        self.assertEqual(self.run_cli("list"), {"ok": True, "jobs": []})

    def test_sessions_are_isolated(self):
        mine = self.run_cli("after", "5", "--label", "mine")["job"]
        other_env = {"PI_WAKE_SESSION_ID": "session_b"}
        other = self.run_cli("after", "5", "--label", "other", env=other_env)["job"]

        self.assertEqual(self.run_cli("list")["jobs"], [mine])
        self.assertEqual(self.run_cli("list", env=other_env)["jobs"], [other])

        # Cannot cancel the other session's job.
        payload = self.run_cli("cancel", other["id"], expect_ok=False)
        self.assertFalse(payload["ok"])
        self.assertTrue((self.base / "jobs" / "session_b" / (other["id"] + ".json")).is_file())

        # Cancelling my job leaves the other untouched.
        payload = self.run_cli("cancel", mine["id"])
        self.assertEqual(payload, {"ok": True, "id": mine["id"]})
        self.assertFalse((self.base / "jobs" / "session_a" / (mine["id"] + ".json")).exists())
        self.assertEqual(self.run_cli("list")["jobs"], [])
        self.assertEqual(self.run_cli("list", env=other_env)["jobs"], [other])

    def test_cancel_missing_and_invalid_id(self):
        payload = self.run_cli("cancel", "0123456789abcdef", expect_ok=False)
        self.assertFalse(payload["ok"])
        for bad in ["", "abc", "ABCDEF0123456789", "../" + "a" * 13, "0" * 15, "0" * 17]:
            with self.subTest(bad=bad):
                payload = self.run_cli("cancel", bad, expect_ok=False)
                self.assertFalse(payload["ok"])

    def test_list_ignores_malformed_or_foreign_files(self):
        job = self.run_cli("after", "5")["job"]
        job_dir = self.base / "jobs" / "session_a"
        (job_dir / "not-an-id.json").write_text("{}")
        (job_dir / ("a" * 16 + ".json")).write_text("not json")
        (job_dir / ("b" * 16 + ".json")).write_text(json.dumps({
            "id": "c" * 16, "label": "x", "due": 1, "interval": 0
        }))
        payload = self.run_cli("list")
        self.assertEqual(payload["jobs"], [job])

    def test_watch_tracks_same_label_separately_and_reports_exit_once(self):
        command = [str(SCRIPT), "watch", "--label", "experiment", "--", sys.executable, "-c",
                   "import sys; print(sys.argv[1], flush=True); sys.exit(int(input()))", "private arg"]
        running = self.base / "running/session_a"
        inbox = self.base / "inbox/session_a"
        tasks = []
        for _ in range(2):
            task = self.enterContext(subprocess.Popen(command, env=self.env, text=True,
                                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE))
            self.addCleanup(task.kill)
            self.assertEqual(task.stdout.readline(), "private arg\n")
            tasks.append(task)
        files = list(running.glob("*.json"))
        self.assertEqual(len(files), 2)
        self.assertFalse(inbox.exists())
        for path in files:
            data = json.loads(path.read_text())
            self.assertNotIn("private arg", path.read_text())
            self.assertEqual(data["source"], "experiment")
            self.assertEqual(data["kind"], "watch_lost")
            self.assertGreater(data["started"], 0)
            self.assertIn(data["pid"], [t.pid for t in tasks])
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        for i, code in enumerate([7, 0]):
            self.assertEqual(tasks[i].communicate(f"{code}\n", timeout=5)[0], "")
            self.assertEqual(tasks[i].returncode, code)
            self.assertEqual(len(list(running.glob("*.json"))), 1 - i)
        events = [json.loads(p.read_text()) for p in inbox.glob("*.json")]
        self.assertCountEqual([(e["source"], e["kind"]) for e in events],
                              [("experiment", "exit_7"), ("experiment", "exit_0")])

    def test_watch_rejects_missing_command_or_listener_before_start(self):
        self.run_cli("watch", "--label", "test", "--", expect_ok=False)
        result = self.run_cli("watch", "--label", "test", "--", sys.executable, "-c", "print(42)",
                              env=dict(PI_CODING_AGENT="true", PI_SESSION_ID="session_a"), expect_ok=False)
        self.assertIn("/reload", result["error"])
        self.assertFalse(self.base.exists())

    @unittest.skipUnless(os.name == "posix", "POSIX signal status")
    def test_watch_forwards_termination(self):
        with subprocess.Popen([str(SCRIPT), "watch", "--label", "signal", "--", sys.executable, "-c",
                               "import time; print('ready', flush=True); time.sleep(5)"],
                              env=self.env, stdout=subprocess.PIPE) as task:
            self.assertEqual(task.stdout.readline(), b"ready\n")
            task.terminate()
            self.assertEqual(task.wait(timeout=3), 143)
        event, = (self.base / "inbox/session_a").glob("*.json")
        self.assertEqual(json.loads(event.read_text())["kind"], "exit_143")

    def test_watch_publish_failure_preserves_exit_and_output(self):
        self.base.mkdir(parents=True)
        (self.base / "inbox").touch()
        result = subprocess.run([str(SCRIPT), "watch", "--label", "test", "--", sys.executable,
                                 "-c", "print(42); raise SystemExit(7)"],
                                env=self.env, text=True, capture_output=True, timeout=5)
        self.assertEqual(result.returncode, 7)
        self.assertEqual(result.stdout, "42\n")
        self.assertIn("cannot publish", result.stderr)
        record, = (self.base / "running/session_a").glob("*.json")
        self.assertEqual(json.loads(record.read_text())["kind"], "exit_7")

    def test_watch_spawn_failure_is_reported(self):
        result = subprocess.run([str(SCRIPT), "watch", "--label", "test", "--", str(self.home / "absent")],
                                env=self.env, capture_output=True, timeout=5)
        self.assertEqual(result.returncode, 127)
        event, = (self.base / "inbox/session_a").glob("*.json")
        self.assertEqual(json.loads(event.read_text())["kind"], "exit_127")
        self.assertFalse(list((self.base / "running/session_a").glob("*.json")))

    def wait_exit(self, task):
        event = self.base / "inbox/session_a" / (task["id"] + ".json")
        deadline = time.monotonic() + 5
        while not event.exists() and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertTrue(event.exists())
        self.assertFalse((self.base / "running/session_a" / event.name).exists())
        return json.loads(event.read_text())

    @unittest.skipUnless(os.name == "posix", "POSIX background monitor")
    def test_background_start_ack_precedes_exit_and_releases_pipes(self):
        log = self.home / "test output.log"
        gate = self.home / "release"
        code = """
import os, signal, sys, time
from pathlib import Path
assert os.getsid(0) == os.getppid()
assert sys.stdin.read() == ''
signal.raise_signal(signal.SIGHUP)
for _ in range(500):
    if Path('release').exists():
        break
    time.sleep(.01)
else:
    sys.exit(98)
print(sys.argv[1], flush=True)
print('done', file=sys.stderr)
sys.exit(7)
"""
        arg = "one argument; $HOME"
        proc = subprocess.run([str(SCRIPT), "watch", "--background", "--log", log.name, "--label",
                               "build", "--", sys.executable, "-c", code, arg], cwd=self.home,
                              env=self.env, input="not forwarded", capture_output=True, text=True, timeout=4)
        try:
            self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
            self.assertEqual(proc.stderr, "")
            task = json.loads(proc.stdout)
            self.assertTrue(task["ok"])
            self.assertEqual(task["status"], "started")
            self.assertEqual(task["log"], str(log))
            self.assertRegex(task["id"], r"^[0-9a-f]{16}$")
            marker = self.base / "running/session_a" / (task["id"] + ".json")
            data = json.loads(marker.read_text())
            self.assertEqual((data["source"], data["pid"]), ("build", task["pid"]))
            self.assertNotIn(arg, marker.read_text())
            self.assertNotIn(log.name, marker.read_text())
            self.assertFalse((self.base / "inbox/session_a").exists())
        finally:
            gate.touch()
        self.assertEqual(self.wait_exit(task)["kind"], "exit_7")
        self.assertEqual(log.read_text(), arg + "\ndone\n")
        self.assertEqual(stat.S_IMODE(log.stat().st_mode), 0o600)
        self.assertEqual(len(list((self.base / "inbox/session_a").glob("*.json"))), 1)

    @unittest.skipUnless(os.name == "posix", "POSIX background monitor")
    def test_background_fast_exit_is_not_spawn_failure(self):
        for status in (0, 127):
            task = self.run_cli("watch", "--label", "fast", "--background", "--", sys.executable,
                                "-c", f"print('not part of ack'); raise SystemExit({status})")
            self.assertEqual(task["status"], "started")
            self.assertIsNone(task["log"])
            self.assertEqual(self.wait_exit(task)["kind"], f"exit_{status}")

    @unittest.skipUnless(os.name == "posix", "POSIX background monitor")
    def test_background_rejection_never_starts_a_job_or_reports_an_exit(self):
        cmd = ("watch", "--label", "test", "--background")
        log = self.home / "build.log"
        proof = self.home / "unexpected"
        argv = ("--", sys.executable, "-c", "import pathlib,sys; pathlib.Path(sys.argv[1]).touch()", str(proof))
        for current, marker in (("session_a", None), ("session_a", "other"), (None, None)):
            env = dict(PI_CODING_AGENT="true", PI_SESSION_ID=current, PI_WAKE_ACTIVE_SESSION=marker)
            failure = self.run_cli(*cmd, "--log", str(log), *argv, env=env, expect_ok=False)
            self.assertIn("/reload", failure["error"])
        self.run_cli(*cmd, "--", expect_ok=False)
        self.run_cli("watch", "--log", str(log), "--label", "test", *argv, expect_ok=False)
        self.assertFalse(self.base.exists())
        self.assertFalse(log.exists())
        log.write_text("preserve")
        link = self.home / "other.log"
        link.symlink_to(log)
        for path in (log, link):
            self.run_cli(*cmd, "--log", str(path), *argv, expect_ok=False)
        self.assertEqual(log.read_text(), "preserve")
        for exe in (self.home / "absent", log):
            outcome = self.run_cli(*cmd, "--", str(exe), expect_ok=False)
            self.assertFalse(outcome["ok"])
            self.assertNotEqual(outcome.get("status"), "unknown")
        self.assertFalse(proof.exists())
        self.assertEqual(list(self.base.rglob("*.json")), [])

    @unittest.skipUnless(os.name == "posix", "POSIX background monitor")
    def test_background_monitor_lost_before_ack_is_unknown(self):
        # Real fork and exec. Simulate losing the monitor just after exec returned.
        harness = """
import os, runpy, subprocess, sys
start = subprocess.Popen
def lose_ack(*args, **kwargs):
    start(*args, **kwargs)
    os._exit(1)
subprocess.Popen = lose_ack
sys.argv.pop(0)
runpy.run_path(sys.argv[0], run_name="__main__")
"""
        p = subprocess.run([sys.executable, "-c", harness, str(SCRIPT), "watch", "--background",
                            "--label", "check", "--", sys.executable, "-c", "pass"],
                           env=self.env, capture_output=True, text=True, timeout=5)
        self.assertNotEqual(p.returncode, 0)
        result = json.loads(p.stdout)
        self.assertFalse(result["ok"])
        self.assertEqual(result["status"], "unknown")
        marker, = (self.base / "running/session_a").glob("*.json")
        self.assertEqual(marker.stem, result["id"])
        self.assertEqual(json.loads(marker.read_text())["kind"], "watch_lost")

    def test_emit_defaults_and_file(self):
        before = int(time.time())
        payload = self.run_cli("emit")
        after = int(time.time())
        self.assertTrue(payload["ok"])
        self.assertRegex(payload["id"], r"^[0-9a-f]{16}$")
        event = payload["event"]
        self.assertEqual(event["source"], "local")
        self.assertEqual(event["kind"], "event")
        self.assertEqual(event["count"], 1)
        self.assertGreaterEqual(event["time"], before)
        self.assertLessEqual(event["time"], after)
        self.assertIsInstance(event["time"], int)
        path = self.base / "inbox" / "session_a" / (payload["id"] + ".json")
        data = json.loads(path.read_text())
        self.assertEqual(data, event)
        self.assertEqual(set(data), {"source", "kind", "count", "time"})
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(path.parent.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE((self.base / "inbox").stat().st_mode), 0o700)
        self.assertEqual([p.name for p in path.parent.iterdir()], [payload["id"] + ".json"])

    def test_emit_custom_values(self):
        payload = self.run_cli(
            "emit", "--source", "agent-link", "--kind", "message", "--count", "3"
        )
        self.assertEqual(payload["event"]["source"], "agent-link")
        self.assertEqual(payload["event"]["kind"], "message")
        self.assertEqual(payload["event"]["count"], 3)

    def test_emit_rejects_bad_fields(self):
        cases = [
            ("--count", "0"),
            ("--count", "-1"),
            ("--count", "1.5"),
            ("--count", "abc"),
            ("--source", "bad source"),
            ("--source", "a/b"),
            ("--source", "x" * 65),
            ("--kind", ""),
            ("--kind", "bad.kind"),
        ]
        for flag, value in cases:
            with self.subTest(flag=flag, value=value):
                payload = self.run_cli("emit", flag, value, expect_ok=False)
                self.assertFalse(payload["ok"])

    def test_emit_sessions_are_isolated(self):
        self.run_cli("emit", "--kind", "a")
        self.run_cli("emit", "--kind", "b", env={"PI_WAKE_SESSION_ID": "session_b"})
        a_files = list((self.base / "inbox" / "session_a").iterdir())
        b_files = list((self.base / "inbox" / "session_b").iterdir())
        self.assertEqual(len(a_files), 1)
        self.assertEqual(len(b_files), 1)
        self.assertEqual(json.loads(a_files[0].read_text())["kind"], "a")
        self.assertEqual(json.loads(b_files[0].read_text())["kind"], "b")

    def test_session_precedence_and_fallback(self):
        other = {"PI_WAKE_SESSION_ID": "primary", "PI_SESSION_ID": "fallback"}
        job = self.run_cli("after", "5", env=other)["job"]
        self.assertTrue((self.base / "jobs" / "primary" / (job["id"] + ".json")).is_file())
        self.assertFalse((self.base / "jobs" / "fallback").exists())

        fallback = {"PI_WAKE_SESSION_ID": None, "PI_SESSION_ID": "fallback"}
        job = self.run_cli("after", "5", env=fallback)["job"]
        self.assertTrue((self.base / "jobs" / "fallback" / (job["id"] + ".json")).is_file())

    def test_session_missing_empty_and_invalid(self):
        for env in [
            {"PI_WAKE_SESSION_ID": None, "PI_SESSION_ID": None},
            {"PI_WAKE_SESSION_ID": ""},
            {"PI_WAKE_SESSION_ID": None, "PI_SESSION_ID": ""},
            {"PI_WAKE_SESSION_ID": ""},
            {"PI_WAKE_SESSION_ID": "../escape"},
            {"PI_WAKE_SESSION_ID": "a/b"},
            {"PI_WAKE_SESSION_ID": "bad session"},
            {"PI_WAKE_SESSION_ID": "x" * 129},
        ]:
            with self.subTest(env=env):
                payload = self.run_cli("list", env=env, expect_ok=False)
                self.assertFalse(payload["ok"])

    def test_explicit_empty_primary_disables_even_if_fallback_set(self):
        env = {"PI_WAKE_SESSION_ID": "", "PI_SESSION_ID": "fallback"}
        payload = self.run_cli("list", env=env, expect_ok=False)
        self.assertFalse(payload["ok"])

    def test_xdg_cache_fallback_to_home(self):
        env = {"XDG_CACHE_HOME": None, "HOME": str(self.home)}
        payload = self.run_cli("emit", "--kind", "home", env=env)
        path = self.home / ".cache" / "pi-wake" / "inbox" / "session_a" / (payload["id"] + ".json")
        self.assertTrue(path.is_file())

    def test_bad_arguments_still_json(self):
        for args in [[], ["bogus"], ["after"], ["cancel"], ["emit", "--unknown"]]:
            with self.subTest(args=args):
                result = subprocess.run(
                    [sys.executable, str(SCRIPT), *args],
                    env=self.env,
                    text=True,
                    capture_output=True,
                    timeout=10,
                )
                self.assertNotEqual(result.returncode, 0)
                payload = json.loads(result.stdout)
                self.assertFalse(payload["ok"])
                self.assertIn("error", payload)


if __name__ == "__main__":
    unittest.main()
