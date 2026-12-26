"""The Herdr GOAL gate. Real interactive clients, disposable named Herdr server."""
import ctypes
import json
import os
from pathlib import Path
import select
import shlex
import subprocess
import sys
import tempfile
import time
import unittest
from uuid import uuid4

from test_herdr_native import claude_fixture
from herdr_clients import clients, exercise, exercise_pi

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def independent(**checks):
    """Run every independent check, reporting failures together without masking the first."""
    failures = []
    for name, check in checks.items():
        try:
            check()
        except Exception as exc:
            exc.add_note(name)
            failures.append(exc)
            print(f"FAIL: {name}: {exc}", flush=True)
        else:
            print(f"PASS: {name}", flush=True)
    if failures:
        raise ExceptionGroup("Herdr acceptance failures", failures)


def suite():
    # Keep Pi helper grants and receipts out of the user's HOME. The isolated
    # Herdr server, not this test runner, launches the native clients.
    home = Path(os.environ["HD_CLAUDE_FIXTURE"]) / "pi-helper"
    home.mkdir()
    os.environ["HOME"] = str(home)
    os.environ["HD_LIVE_TEST"] = "1"
    os.environ.pop("HD_TEST_DELEGATE", None)
    tests = unittest.defaultTestLoader.discover(str(HERE), "test_herdr*.py")
    result = unittest.TextTestRunner(verbosity=2).run(tests)
    require(result.wasSuccessful() and not result.skipped and result.testsRun >= 23,
            "lifecycle cases missing, failed or skipped")


def inventory(snap):
    return {
        "tabs": {t["tab_id"] for t in snap["tabs"]},
        "panes": {(p["pane_id"], p["terminal_id"]) for p in snap["panes"]},
        "agents": {(a["pane_id"], a.get("name")) for a in snap["agents"] if a.get("name")},
    }


def gate(tmp, env, mode="--suite"):
    require(sys.platform == "linux" and hasattr(os, "pidfd_open"), "Linux pidfds required")
    name = "goal-" + uuid4().hex[:16]
    base = ["herdr", "--session", name]

    def call(*args):
        output = subprocess.check_output([*base, *args], env=env, timeout=8, text=True, stderr=subprocess.PIPE)
        return json.loads(output)["result"] if output.strip() else None

    def snapshot():
        return call("api", "snapshot")["snapshot"]

    def processes(pane):
        return call("pane", "process-info", "--pane", pane)["process_info"]

    # Adopt orphaned grandchildren, including new-session daemons. Inspect only
    # our process tree, never other users' command lines or environments.
    libc = ctypes.CDLL(None, use_errno=True)
    require(libc.prctl(36, 1, 0, 0, 0) == 0, "PR_SET_CHILD_SUBREAPER unavailable")

    def descendants():
        pending = [os.getpid()]
        while pending:
            for path in Path(f"/proc/{pending.pop()}/task").glob("*/children"):
                try:
                    children = path.read_text().split()
                except (FileNotFoundError, ProcessLookupError):
                    continue
                for child in map(int, children):
                    if child != server.pid:
                        try:
                            if os.waitpid(child, os.WNOHANG)[0]:
                                continue
                        except ChildProcessError:  # still supervised by its parent
                            pass
                    yield child
                    pending.append(child)

    server = subprocess.Popen([*base, "server"], env=env, cwd=ROOT, stdout=subprocess.DEVNULL)
    tracked = {}
    try:
        for _ in range(100):
            require(server.poll() is None, "isolated Herdr server exited")
            try:
                initial = snapshot()
                break
            except subprocess.CalledProcessError:
                time.sleep(.1)
        else:
            raise RuntimeError("Herdr unavailable")
        require(not initial["panes"], "not an empty isolated Herdr session")
        workspace = call("workspace", "create", "--cwd", str(ROOT))["root_pane"]["workspace_id"]
        # Dispatch from the middle, with a sentinel on each side of the caller.
        root = call("tab", "create", "--workspace", workspace, "--focus", "--cwd", str(ROOT))["root_pane"]
        call("tab", "create", "--workspace", workspace, "--no-focus", "--cwd", str(ROOT))
        initial = snapshot()
        before = inventory(initial)
        require(len(before["tabs"]) == len(before["panes"]) == 3 and
                initial["tabs"][1]["tab_id"] == root["tab_id"] and initial["tabs"][1]["focused"],
                "missing sentinels around caller")
        originals = {p: processes(p)["shell_pid"] for p, _ in before["panes"]}
        baseline = set(descendants())
        require(server.pid in baseline and set(originals.values()) <= baseline, "cannot inspect server descendants")
        log, status = tmp / "test.log", tmp / "status"
        cmd = shlex.join([sys.executable, str(Path(__file__).resolve()), mode, name])
        script = f"{cmd} >{shlex.quote(str(log))} 2>&1; echo $? >{shlex.quote(str(status))}"

        def interaction():
            call("pane", "run", root["pane_id"], "sh -c " + shlex.quote(script))
            deadline = time.monotonic() + 480
            while not status.exists() or not status.stat().st_size:
                require(time.monotonic() < deadline, "goal check timed out")
                for pane, _ in inventory(snapshot())["panes"]:
                    if pane in originals:
                        continue
                    try:
                        info = processes(pane)
                    except subprocess.CalledProcessError:
                        if pane in {p["pane_id"] for p in snapshot()["panes"]}:
                            raise
                        continue
                    for pid in [info["shell_pid"], *(p["pid"] for p in info["foreground_processes"])]:
                        if pid > 0 and pid not in tracked:
                            try:
                                tracked[pid] = os.pidfd_open(pid)
                            except ProcessLookupError:
                                pass
                time.sleep(.15)
            print(log.read_text(), end="")
            require(status.read_text().strip() == "0", "lifecycle suite failed")

        def residue():
            # Measure before teardown. Closing the test server cannot mask leaks.
            poll = select.poll()
            for fd in tracked.values():
                poll.register(fd, select.POLLIN)
            deadline = time.monotonic() + 5
            while True:
                after = inventory(snapshot())
                exited = {fd for fd, _ in poll.poll(0)}
                alive = [pid for pid, fd in tracked.items() if fd not in exited]
                stray = set(descendants()) - baseline
                if before == after and not alive and not stray:
                    break
                require(time.monotonic() < deadline, f"residue or collateral loss: {before=} {after=} {alive=} {stray=}")
                time.sleep(.15)
            print(f"Verified {len(tracked)} exited processes; no extra agents, panes or tabs.")

        def original_shell(pane, pid):
            require(processes(pane)["shell_pid"] == pid, f"original shell replaced: {pane}")

        independent(interaction=interaction, residue=residue,
                    observed=lambda: require(tracked, "no child process observed"),
                    **{f"original {p}": (lambda p=p, pid=pid: original_shell(p, pid))
                       for p, pid in originals.items()})
    finally:
        for fd in tracked.values():
            os.close(fd)
        try:
            subprocess.run(["herdr", "session", "stop", name], env=env, check=True, timeout=10)
        finally:
            if server.poll() is None:
                try:
                    server.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait()
            subprocess.run(["herdr", "session", "delete", name], env=env, check=True, timeout=10)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] in ("--suite", "--clients"):
        require(sys.argv[2] in Path(os.environ["HERDR_SOCKET_PATH"]).parts, "wrong session")
        if sys.argv[1] == "--clients":
            independent(pi=exercise_pi, codex=lambda: exercise("codex"), opencode=lambda: exercise("opencode"))
        else:
            suite()
    else:
        require(len(sys.argv) == 1, "usage: python3 tests/skills/agent-delegation/check_herdr_goal.py")
        env = {k: v for k, v in os.environ.items()
               if not k.startswith(("HERDR_", "CLAUDE_", "ANTHROPIC_"))
               and k not in ("PI_SESSION_ID", "PI_WAKE_ACTIVE_SESSION", "XDG_CACHE_HOME")}

        def offline():
            subprocess.run(["node", "--test", *sorted(HERE.glob("herdr-*.test.mts"))], check=True)

        def local_clients():
            with tempfile.TemporaryDirectory() as tmp, clients(Path(tmp)) as isolated:
                gate(Path(tmp), isolated, "--clients")

        def lifecycle():
            with tempfile.TemporaryDirectory() as tmp, claude_fixture(Path(tmp), env):
                gate(Path(tmp), env)

        independent(offline=offline, local_clients=local_clients, lifecycle=lifecycle)
