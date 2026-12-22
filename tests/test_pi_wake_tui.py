"""Exercise /wake, the footer, and the bundled CLI in one real Pi terminal."""
import json
import os
import re
import select
import shutil
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

PACKAGES = Path(__file__).resolve().parents[1] / "packages"
WAKE = PACKAGES / "pi-wake"
CLI = WAKE / "skills/pi-wake/scripts/pi-wake"


@unittest.skipUnless(os.name == "posix" and shutil.which("pi"), "requires Pi and a POSIX terminal")
class WakeTerminalTests(unittest.TestCase):
    def setUp(self):
        import termios

        home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.env = dict(HOME=str(home), XDG_CACHE_HOME=str(home / "cache"), PATH=os.environ["PATH"],
                        TERM="xterm-256color", PI_OFFLINE="1")
        fixture = home / "session.ts"
        fixture.write_text("""
            import { writeFileSync } from "node:fs";
            export default pi => pi.on("session_start", (_, ctx) => {
                writeFileSync("session", ctx.sessionManager.getSessionId());
                ctx.ui.notify("session ready");
            });
        """)
        self.master, slave = os.openpty()
        self.addCleanup(os.close, self.master)
        self.addCleanup(os.close, slave)
        termios.tcsetwinsize(slave, (32, 100))
        cmd = ["pi", "--offline", "--no-session", "--no-approve", "--tui-mode", "fullscreen",
               "-e", str(WAKE / "extensions/index.ts"), "-e", str(PACKAGES / "pi-flex-footer/extensions/index.ts"),
               "-e", str(fixture), "--model", "openai/gpt-5.4-mini", "--api-key", "test"]
        self.pi = self.enterContext(subprocess.Popen(cmd, cwd=home, env=self.env, stdin=slave,
                                                     stdout=slave, stderr=slave))
        self.addCleanup(self.pi.kill)
        self.wait_for("session ready")
        self.env["PI_WAKE_SESSION_ID"] = (home / "session").read_text()

    def wake(self, *args):
        return json.loads(subprocess.check_output([str(CLI), *args], env=self.env, timeout=5))

    def wait_for(self, *values):
        output = b""
        deadline = time.monotonic() + 8
        while self.pi.poll() is None and time.monotonic() < deadline:
            if select.select([self.master], [], [], 0.2)[0]:
                output += os.read(self.master, 65536)
                plain = re.sub(r"\x1b\[[0-9;?]*[a-zA-Z]", "", output.decode(errors="replace"))
                if all(value in plain for value in values):
                    return
        self.fail(f"Missing {values!r}: {output[-1600:].decode(errors='replace')!r}")

    def test_manage_timers_and_defer_events_behind_draft(self):
        os.write(self.master, b"/wake\r")
        self.wait_for("No timers or pending events")
        once = self.wake("after", "600", "--label", "build")["job"]
        self.wait_for("build in 10m")
        recurring = self.wake("every", "300", "--label", "lint")["job"]
        self.wait_for("2 · next in 5m")
        os.write(self.master, b"/wake\r")
        self.wait_for("every 5m")
        os.write(self.master, b"\r")
        self.wait_for(recurring["id"])
        os.write(self.master, b"\x1b")
        self.wait_for("────")
        self.assertEqual(len(self.wake("list")["jobs"]), 2)

        os.write(self.master, b"/wake\r")
        self.wait_for("every 5m")
        os.write(self.master, b"\r")
        self.wait_for(recurring["id"])
        os.write(self.master, b"\r")
        self.wait_for("Cancelled · lint", "build in 10m")
        self.assertEqual(self.wake("list")["jobs"], [once])

        self.wake("cancel", once["id"])
        self.wait_for("gpt-5.4-mini")  # Model row returns to the bottom when the status disappears.

        os.write(self.master, b"unsent draft")
        self.wait_for("unsent draft")
        self.wake("emit", "--source", "build", "--kind", "finished")
        self.wait_for("🕐 1 pending")
        self.wake("after", "0.1", "--label", "check")
        self.wait_for("check due · 1 pending")
        events = Path(self.env["XDG_CACHE_HOME"], "pi-wake/inbox", self.env["PI_WAKE_SESSION_ID"])
        self.assertEqual(len(list(events.glob("*.json"))), 1)
