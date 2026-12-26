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

PACKAGES = Path(__file__).resolve().parents[3] / "packages"
WAKE = PACKAGES / "pi-wake"
CLI = WAKE / "skills/pi-wake/scripts/pi-wake"


@unittest.skipUnless(os.name == "posix" and shutil.which("pi"), "requires Pi and a POSIX terminal")
class WakeTerminalTests(unittest.TestCase):
    def setUp(self):
        import termios

        self.home = home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.env = dict(HOME=str(home), XDG_CACHE_HOME=str(home / "cache"), PATH=os.environ["PATH"],
                        TERM="xterm-256color", PI_OFFLINE="1")
        fixture = home / "session.ts"
        fixture.write_text("""
            import { writeFileSync } from "node:fs";
            import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
            export default pi => {
                const fake = fauxProvider({ provider: "offline", models: [{ id: "wake-test" }] });
                const respond = context => {
                    writeFileSync("request-" + fake.state.callCount, JSON.stringify(context.messages));
                    return fauxAssistantMessage("OK");
                };
                fake.setResponses([respond, respond]);
                pi.registerProvider(fake.provider);
                pi.registerCommand("hold", {
                    handler: (_, ctx) => ctx.ui.select("Test dialog", ["Close"]),
                });
                pi.on("session_start", (_, ctx) => {
                    writeFileSync("session", ctx.sessionManager.getSessionId());
                    ctx.ui.notify("session ready");
                });
                pi.on("agent_settled", (_, ctx) => {
                    writeFileSync("editor", ctx.ui.getEditorText());
                    ctx.ui.notify("settled " + fake.state.callCount);
                });
            };
        """)
        self.master, slave = os.openpty()
        self.addCleanup(os.close, self.master)
        self.addCleanup(os.close, slave)
        termios.tcsetwinsize(slave, (32, 100))
        cmd = ["pi", "--offline", "--no-session", "--no-approve", "--tui-mode", "fullscreen",
               "-e", str(WAKE / "extensions/index.ts"), "-e", str(PACKAGES / "pi-footer/extensions/index.ts"),
               "-e", str(fixture), "--model", "offline/wake-test"]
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

    def hold_dialog(self):
        os.write(self.master, b"/hold\r")
        self.wait_for("Test dialog")

    @unittest.skipUnless(Path("/proc/sys/kernel/random/boot_id").is_file(), "Linux boot identity")
    def test_previous_boot_does_not_appear_running(self):
        self.hold_dialog()
        root = Path(self.env["XDG_CACHE_HOME"], "pi-wake")
        session = self.env["PI_WAKE_SESSION_ID"]
        marker = root / "running" / session / "0123456789abcdef.json"
        marker.parent.mkdir(parents=True)
        birth = Path("/proc/self/stat").read_text().rsplit(")", 1)[1].split()[19]
        marker.write_text(json.dumps(dict(source="old", kind="watch_lost", pid=os.getpid(),
                                          time=1, count=1, started=1000, birth=birth, boot="old-boot")))
        self.wait_for("💤 1 pending")
        self.assertFalse(marker.exists())
        self.assertTrue((root / "inbox" / session / marker.name).is_file())

    def test_killed_watch_reports_unknown_outcome_once(self):
        self.hold_dialog()
        with subprocess.Popen([str(CLI), "watch", "--label", "lost_task", "--", "sh", "-c", "read line"],
                              env=self.env, stdin=subprocess.PIPE) as task:
            try:
                self.wait_for("💤 1 running")
                task.kill()
                task.wait(timeout=3)
            finally:
                task.stdin.close()
        self.wait_for("💤 1 pending")
        root = Path(self.env["XDG_CACHE_HOME"], "pi-wake")
        event, = (root / "inbox" / self.env["PI_WAKE_SESSION_ID"]).glob("*.json")
        self.assertEqual(json.loads(event.read_text())["kind"], "watch_lost")
        self.assertFalse(list((root / "running").rglob("*.json")))

    def test_watch_running_then_pending(self):
        self.wake("after", "600", "--label", "cutoff")
        with subprocess.Popen([str(CLI), "watch", "--label", "matrix_seed", "--", "sh", "-c",
                               "read line; exit 7"], env=self.env, stdin=subprocess.PIPE) as task:
            try:
                self.wait_for("cutoff in 10m · 1 running")
                os.write(self.master, b"/wake\r")
                self.wait_for("Running · matrix_seed · ")
                os.write(self.master, b"\x1b[B\r")
                self.wait_for("matrix_seed · Started")
                self.assertIsNone(task.poll())
                os.write(self.master, b"/wake\r")
                self.wait_for("Running · matrix_seed · ")
                task.communicate(b"done\n", timeout=5)
                self.assertEqual(task.returncode, 7)
                self.wait_for("cutoff in 10m · 1 pending")
            finally:
                if task.poll() is None:
                    task.kill()
        os.write(self.master, b"\x1b")
        self.wait_for("────")

    def test_manage_timers(self):
        os.write(self.master, b"/wake\r")
        self.wait_for("No timers, running tasks or pending events")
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
        os.write(self.master, b"\r")  # Default No must survive a second Enter.
        self.wait_for("────")
        self.assertEqual(len(self.wake("list")["jobs"]), 2)

        os.write(self.master, b"/wake\r")
        self.wait_for("every 5m")
        os.write(self.master, b"\r")
        self.wait_for(recurring["id"])
        os.write(self.master, b"\x1b[B\r")
        self.wait_for("Cancelled · lint", "build in 10m")
        self.assertEqual(self.wake("list")["jobs"], [once])

        self.wake("cancel", once["id"])
        self.wait_for("wake-test")  # Model row returns when the status disappears.

    def test_drafts_do_not_block_wakes_or_enter_model_context(self):
        os.write(self.master, b"   ")
        self.wake("emit", "--source", "build_complete")
        self.wait_for("settled 1")
        self.assertEqual((self.home / "editor").read_text(), "   ")
        self.assertIn("build_complete", (self.home / "request-1").read_text())

        os.write(self.master, b"unsent draft!\x1b[D")
        self.wait_for("unsent draft")
        self.wake("after", "0.1", "--label", "second_reminder")
        self.wait_for("settled 2")
        self.assertEqual((self.home / "editor").read_text(), "   unsent draft!")
        request = (self.home / "request-2").read_text()
        self.assertIn("second_reminder", request)
        self.assertNotIn("unsent draft", request)
        os.write(self.master, b"s")
        self.wait_for("unsent drafts!")

    def test_dialog_defers_delivery_until_closed(self):
        self.hold_dialog()
        self.wake("emit", "--source", "build", "--kind", "finished")
        self.wait_for("💤 1 pending")
        self.wake("after", "0.1", "--label", "check")
        self.wait_for("check due · 1 pending")
        self.assertFalse((self.home / "request-1").exists())
        os.write(self.master, b"\x1b")
        self.wait_for("settled 1")
