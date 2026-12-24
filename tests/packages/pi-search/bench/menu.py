"""Run python3 bench/menu.py from tests/packages/pi-search after npm ci --prefix packages at the root. Requires Pi and a Unix PTY."""
import json
import os
from pathlib import Path
import pty
import re
import select
import shutil
import signal
import subprocess
import tempfile
import time

packages = Path(__file__).resolve().parents[4] / "packages"
root = packages / "pi-search"


def run(folder, upgrade):
    ext = folder / "extension"
    agent = folder / "agent"
    agent.mkdir()
    ext.mkdir()
    (ext / "node_modules").symlink_to(packages / "node_modules")
    shutil.copytree(root / "src", ext / "src")
    shutil.copy(root / "package.json", ext)
    # Warm Pi's module cache with the release before menuRows was introduced.
    for name in ("index.ts", "src/settings.mjs"):
        if upgrade:
            (ext / name).write_bytes(subprocess.check_output(["git", "show", "c4ed9d5:" + name], cwd=root))
        else:
            shutil.copy(root / name, ext / name)

    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(folder)
        env = dict(HOME=str(folder), PATH=os.environ["PATH"], TERM="xterm-256color", LANG="en_US.UTF-8",
                   PI_CODING_AGENT_DIR=str(agent), EXA_API_KEY="placeholder", PI_OFFLINE="1")
        os.execvpe("pi", ["pi", "-ne", "-e", str(ext / "index.ts"), "--offline", "--no-session",
                         "--no-mcp", "-ns", "-np", "-nc"], env)

    def expect(marker, keys=b""):
        os.write(fd, keys)
        end = time.monotonic() + 8
        data = b""
        while time.monotonic() < end:
            if not select.select([fd], [], [], max(0, end - time.monotonic()))[0]:
                break
            data += os.read(fd, 65536)
            plain = re.sub(rb"\x1b\[[0-9;:?<>]*[ -/]*[@-~]", b"", data).decode(errors="replace")
            if marker in plain:
                return plain
            if "uncaughtException" in plain:
                break
        raise AssertionError(f"Pi did not render {marker!r}: {data[-800:]!r}")

    def command(name, marker):
        os.write(fd, name.encode())
        time.sleep(0.15)
        return expect(marker, b"\r")

    try:
        import termios
        termios.tcsetwinsize(fd, (42, 132))
        expect("docs/models.md")
        shutil.copy(root / "index.ts", ext)
        shutil.copy(root / "src/settings.mjs", ext / "src")
        command("/reload", "Reloaded keybindings")
        menu = command("/scoped-search", "Esc Cancel")
        assert menu.index("[ ] Exa Lite") < menu.index("[ ] Parallel Fast") < menu.index("[ ] Keenable API")
        assert menu.index("[ ] Keenable API") < menu.index("[1] Exa MCP") < menu.index("[2] Parallel MCP")
        assert "j/k Select" in menu and "J/K Reorder" in menu
        expect("› [1] Exa Lite", b" ")
        expect("› [ ] Exa Lite", b" ")
        expect("› [ ] Parallel Fast", b"j")
        expect("› [ ] Exa Lite", b"k")
        expect("› [ ] Parallel Fast", b"\x1b[B")
        expect("› [ ] Keenable API", b"j")
        expect("› [1] Exa MCP", b"j")
        expect("› [2] Exa MCP", b"J")
        expect("› [1] Exa MCP", b"K")
        expect("› [2] Exa MCP", b"\x1b[1;2B")
        expect("› [1] Exa MCP", b"\x1b[1;2A")
        expect("› [2] Exa MCP", b"J")
        expect("› [ ] Exa MCP", b" ")
        expect("› [2] Keenable · anonymous", b"j")
        expect("› [ ] Exa MCP", b"\x1b[A")
        expect("Parallel: 1", b"p")
        read = expect("Try in order", b"\t")
        assert "Local PDF" not in read and "p Parallel" not in read
        expect("› [ ] Exa MCP", b"pj")
        # Reorder a disabled reader, then disable the previous first reader.
        expect("› [ ] Exa MCP", b"J")
        expect("› [2] Jina Reader", b"k")
        expect("› [1] HTTP", b"k")
        expect("› [ ] HTTP", b" ")
        expect("Saved:", b"\r")
        path = agent / "search" / "settings.json"
        saved = json.loads(path.read_text())
        assert saved["search"] == ["parallel-mcp", "keenable"]
        assert saved["read"] == ["jina", "keenable"]
        assert saved["menuOrder"]["search"][3:6] == ["parallel-mcp", "exa-mcp", "keenable"]
        assert saved["menuOrder"]["read"] == ["http", "jina", "exa-mcp", "keenable", "gh"]
        assert saved["width"] == 1
        # Pi may retain the pre-upgrade .mjs exports until the process restarts.
        if not upgrade:
            assert "maxChars" not in saved
        menu = command("/scoped-search", "Esc Cancel")
        assert menu.index("[1] Parallel MCP") < menu.index("[ ] Exa MCP") < menu.index("[2] Keenable · anonymous")
        for row in ("[ ] Parallel Fast", "[ ] Keenable API", "[1] Parallel MCP", "[ ] Exa MCP"):
            expect("› " + row, b"j")
        expect("› [2] Exa MCP", b" ")
        read = expect("Try in order", b"\t")
        assert read.index("[ ] HTTP") < read.index("[1] Jina") < read.index("[ ] Exa MCP")
        expect("› [1] HTTP", b"p ")
        # Pi may coalesce identical notifications on consecutive saves.
        os.write(fd, b"\r")
        end = time.monotonic() + 3
        while json.loads(path.read_text()) == saved and time.monotonic() < end:
            time.sleep(0.02)
        saved = json.loads(path.read_text())
        assert saved["search"] == ["parallel-mcp", "exa-mcp", "keenable"]
        assert saved["read"] == ["http", "jina", "keenable"]
        assert saved["width"] == 1
        # Explicit JSON takes precedence over display metadata, including empty scopes.
        saved["search"] = ["keenable", "exa-mcp"]
        saved["read"] = []
        path.write_text(json.dumps(saved))
        menu = command("/scoped-search", "Esc Cancel")
        assert menu.index("[1] Keenable · anonymous") < menu.index("[2] Exa MCP")
        expect("› [1] Exa Lite", b" ")
        expect("Try in order", b"\t")
        os.write(fd, b"\x1b")
        time.sleep(0.35)
        assert json.loads(path.read_text()) == saved
        print("PASS: Pi reload, stable toggles, reorder, save, reopen, manual priorities and cancel")
    finally:
        os.close(fd)
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        os.waitpid(pid, 0)


for upgrade in (True, False):
    with tempfile.TemporaryDirectory() as tmp:
        run(Path(tmp), upgrade)
