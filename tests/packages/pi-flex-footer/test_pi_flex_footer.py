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


@unittest.skipUnless(os.name == "posix" and shutil.which("pi"), "requires Pi and a POSIX terminal")
class PiFlexFooterTests(unittest.TestCase):
    def test_footer_reflows_on_resize(self):
        import termios

        home = self.enterContext(tempfile.TemporaryDirectory())
        env = dict(HOME=home, PATH=os.environ["PATH"], TERM="xterm-256color", PI_OFFLINE="1")
        agent = ["--agent-dir", str(Path(home) / "agent")]
        subprocess.run(["pi", "install", *agent, "--approve", str(PACKAGE)], cwd=home,
                       env=env, check=True, timeout=15, stdout=subprocess.DEVNULL)

        master, slave = os.openpty()
        self.addCleanup(os.close, master)
        self.addCleanup(os.close, slave)
        termios.tcsetwinsize(slave, (24, 16))
        model = "gpt-5.4-mini"
        fixture = Path(home) / "usage.ts"
        fixture.write_text("""
            export default pi => pi.on("session_start", () => {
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
        pi = self.enterContext(subprocess.Popen(cmd, cwd=home, env=env, stdin=slave,
                                                stdout=slave, stderr=slave))
        self.addCleanup(pi.kill)

        def check_footer(*, same_line):
            output = b""
            rows = []
            deadline = time.monotonic() + 8
            while pi.poll() is None and time.monotonic() < deadline:
                if not select.select([master], [], [], 0.2)[0]:
                    continue
                output += os.read(master, 65536)
                # Inspect the bottom rows, not startup messages or the window title.
                plain = re.sub(r"\x1b\[[0-9;]*[mK]", "", output.decode(errors="replace"))
                rows = re.findall(r"\x1b\[(?:1[89]|2[0-4]);1H([^\x1b\r\n]*)", plain)
                fields = ("↑12k", "↓4.0k", "R15k", "W3.0k", "$0.420", "%/", "(auto)", model, "high")
                if all(field in " ".join(rows) for field in fields):
                    if any(model in row and ("%/" in row) == same_line for row in rows):
                        return
            self.fail(f"Expected {model} with same_line={same_line}: {rows or output[-500:]}")

        check_footer(same_line=False)
        termios.tcsetwinsize(slave, (24, 100))
        pi.send_signal(signal.SIGWINCH)
        check_footer(same_line=True)
