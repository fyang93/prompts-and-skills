"""Exercise the installed footer in a real, narrow Pi terminal."""
import os
import re
import select
import shutil
import signal
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

PACKAGE = Path(__file__).resolve().parents[3] / "packages/pi-flex-footer"


@unittest.skipUnless(os.name == "posix" and shutil.which("pi") and shutil.which("git"),
                     "requires Pi, Git and a POSIX terminal")
class PiFlexFooterTests(unittest.TestCase):
    def test_footer_reflows_on_resize(self):
        import termios

        home = self.enterContext(tempfile.TemporaryDirectory())
        env = dict(HOME=home, PATH=os.environ["PATH"], TERM="xterm-256color", PI_OFFLINE="1")
        agent = ["--agent-dir", str(Path(home) / "agent")]
        subprocess.run(["pi", "install", *agent, "--approve", str(PACKAGE)], cwd=home,
                       env=env, check=True, timeout=15, stdout=subprocess.DEVNULL)

        workspace = Path(home) / "long-footer-workspace"
        subprocess.run(["git", "init", "-q", "-b", "feature/long-branch-name", str(workspace)],
                       env=env, check=True, timeout=5)
        master, slave = os.openpty()
        self.addCleanup(os.close, master)
        self.addCleanup(os.close, slave)
        termios.tcsetwinsize(slave, (24, 16))
        model = "gpt-5.4-mini"
        fixture = Path(home) / "usage.ts"
        fixture.write_text("""
            export default pi => pi.on("session_start", (_, ctx) => {
                pi.setSessionName("long-session-title");
                ctx.ui.setStatus("wake", "wake in 10m");
                ctx.ui.setStatus("build", "build passed");
                pi.appendUsage({
                    kind: "test", provider: "openai", model: "gpt-5.4-mini",
                    usage: { input: 12000, output: 4000, cacheRead: 15000, cacheWrite: 3000,
                             totalTokens: 34000, cost: { input: 0.42, output: 0, cacheRead: 0,
                                                        cacheWrite: 0, total: 0.42 } }
                });
            });
        """)
        cmd = ["pi", *agent, "--offline", "--no-session", "--no-approve", "-e", str(fixture),
               "--tui-mode", "fullscreen", "--model", f"openai/{model}:high", "--api-key", "test"]
        pi = self.enterContext(subprocess.Popen(cmd, cwd=workspace, env=env, stdin=slave,
                                                stdout=slave, stderr=slave))
        self.addCleanup(pi.kill)

        def check_footer(*, same_line):
            location = "~/long-footer-workspace (feature/long-branch-name) • long-session-title"
            statuses = "build passed wake in 10m"
            fields = (location, "↑12k", "↓4.0k", "R15k", "W3.0k", "$0.420", "%/", "(auto)", model, "high", statuses)
            output = b""
            rows = []
            deadline = time.monotonic() + 8
            while pi.poll() is None and time.monotonic() < deadline:
                if not select.select([master], [], [], 0.2)[0]:
                    continue
                output += os.read(master, 65536)
                # Only the latest paint of each row counts, not text from earlier frames.
                plain = re.sub(r"\x1b\[[0-9;]*[mK]", "", output.decode(errors="replace"))
                screen = dict(re.findall(r"\x1b\[(\d+);1H([^\x1b\r\n]*)", plain))
                rows = [screen.get(str(i), "").rstrip() for i in range(8, 25)]
                content = "".join(rows).replace(" ", "")
                if not all(field.replace(" ", "") in content for field in fields):
                    continue
                if same_line and (location not in rows or statuses not in rows):
                    continue
                if any(model in row and ("%/" in row) == same_line for row in rows):
                    return
            self.fail(f"Expected {model} with same_line={same_line}: {rows or output[-500:]}")

        check_footer(same_line=False)
        termios.tcsetwinsize(slave, (24, 100))
        pi.send_signal(signal.SIGWINCH)
        check_footer(same_line=True)
