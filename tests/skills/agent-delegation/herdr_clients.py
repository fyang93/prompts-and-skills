"""Codex and OpenCode interactive acceptance, with isolated state and loopback APIs."""
from contextlib import contextmanager
import http.server
import json
import os
from pathlib import Path
import shlex
import signal
import shutil
import subprocess
import threading
import time
import tomllib
from uuid import uuid4

from test_herdr_native import herdr, native_caller, reject_request, request_fixture, session_id


class Provider(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        if b"QuotaProbe-" in body:
            if self.path == "/v1/responses":
                return reject_request(self, 429, "insufficient_quota")
            # OpenCode retries 429; 402 is terminal.
            return reject_request(self, 402, "insufficient_balance")
        answer = "second-ok" if b"Followup-" in body else "first-ok"
        time.sleep(2)  # allow the working state to be observed
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()

        def send(**data):
            self.wfile.write(("data: " + json.dumps(data) + "\n\n").encode())

        key = uuid4().hex
        if self.path == "/v1/responses":
            msg = dict(type="message", role="assistant", id="msg_" + key, status="completed",
                       phase="final_answer", content=[dict(type="output_text", text=answer)])
            response = dict(id="resp_" + key, object="response", created_at=int(time.time()), model="gpt-5.4",
                            status="completed", output=[msg], usage=dict(input_tokens=15, output_tokens=3, total_tokens=18))
            send(type="response.created", response=dict(response, status="in_progress", output=[]))
            send(type="response.output_item.added", output_index=0, item=dict(msg, content=[], status="in_progress"))
            send(type="response.output_text.delta", output_index=0, content_index=0, item_id=msg["id"], delta=answer)
            send(type="response.output_item.done", output_index=0, item=msg)
            send(type="response.completed", response=response)
        elif self.path == "/v1/chat/completions":
            for delta, reason in [({"role": "assistant", "content": answer}, None), ({}, "stop")]:
                send(id="chatcmpl-" + key, model="local", object="chat.completion.chunk", created=int(time.time()),
                     choices=[dict(index=0, delta=delta, finish_reason=reason)])
            self.wfile.write(b"data: [DONE]\n\n")


@contextmanager
def clients(root):
    """Do not copy credentials, trust a new hook, or install packages over the network."""
    project = root / "empty"
    project.mkdir()
    codex = root / ".codex"
    codex.mkdir()
    user = Path(os.environ.get("CODEX_HOME", Path.home() / ".codex"))
    hooks = user / "hooks.json"
    hook = json.loads(hooks.read_text())["hooks"]["SessionStart"][0]["hooks"][0]
    if shlex.split(hook["command"]) != ["bash", str(user / "herdr-agent-state.sh"), "session"]:
        raise RuntimeError("need the reviewed Herdr Codex session hook")
    trusted = tomllib.loads((user / "config.toml").read_text())["hooks"]["state"][str(hooks) + ":session_start:0:0"]
    (codex / "hooks.json").write_text(json.dumps({"hooks": {"SessionStart": [{"hooks": [hook]}]}}))
    config = root / ".config"
    op = config / "opencode"
    op.mkdir(parents=True)
    packages = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "opencode"
    shutil.copytree(packages / "node_modules", op / "node_modules")
    for filename in ["package.json", "package-lock.json"]:
        shutil.copyfile(packages / filename, op / filename)
    env = {k: v for k, v in os.environ.items() if k in ("PATH", "TERM", "LANG", "SHELL")}
    (config / "fish").mkdir()
    (config / "fish/config.fish").write_text("set -gx PATH " + shlex.join(env["PATH"].split(":")) + " $PATH\n")
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Provider) as server:
        url = f"http://127.0.0.1:{server.server_port}/v1"
        (codex / "config.toml").write_text(f'''model = "gpt-5.4"
model_provider = "local"
check_for_update_on_startup = false
[model_providers.local]
name = "local"
base_url = "{url}"
wire_api = "responses"
requires_openai_auth = false
[features]
hooks = true
[hooks.state."{codex}/hooks.json:session_start:0:0"]
trusted_hash = "{trusted["trusted_hash"]}"
[projects."{project}"]
trust_level = "trusted"
''')
        local = dict(npm="@ai-sdk/openai-compatible", name="test", options=dict(baseURL=url, apiKey="local"),
                     models=dict(local=dict(name="local")))
        options = dict(model="local/local", small_model="local/local", enabled_providers=["local"], provider=dict(local=local))
        env.update(HOME=str(root), XDG_CONFIG_HOME=str(config), CODEX_HOME=str(codex),
                   OPENCODE_CONFIG_CONTENT=json.dumps(options), OPENCODE_DISABLE_MODELS_FETCH="1",
                   OPENCODE_DISABLE_AUTOUPDATE="1", OPENCODE_DISABLE_DEFAULT_PLUGINS="1",
                   HTTPS_PROXY="http://127.0.0.1:1", HTTP_PROXY="http://127.0.0.1:1", NO_PROXY="127.0.0.1,localhost")
        (root / ".pi/agent/extensions").mkdir(parents=True)
        for client in ("opencode", "pi"):
            subprocess.run(["herdr", "integration", "install", client], check=True, env=env, cwd=project)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            yield env
        finally:
            server.shutdown()


def exercise_pi():
    """Use the same controlled Pi turns as Tern, under real Herdr identity hooks."""
    from check_tern_delegation import CLI, Model, check_recursive, check_steer, configure_pi, wait

    root = Path.home()
    cwd = root / "empty"
    env = request_fixture(root, "pi")

    def call(*args, code=0):
        proc = subprocess.run([CLI, *args], cwd=cwd, env=env, capture_output=True, text=True, timeout=60)
        assert proc.returncode == code, (args, proc.stdout, proc.stderr)
        return json.loads(proc.stdout)

    def panes():
        return {p["pane_id"] for p in herdr("pane", "list")["panes"]}

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Model) as server:
        agent = configure_pi(root, f"http://127.0.0.1:{server.server_port}/v1")
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            # One native turn larger than 8 MiB, without sending padding to a model.
            large = agent / "extensions" / "large.ts"
            large.write_text("""export default function(pi) {
              pi.on('before_agent_start', ({ prompt }) => {
                if (prompt === 'steer-start') for (let i = 0; i < 10; i++)
                  pi.appendEntry('padding', { data: 'x'.repeat(1024 * 1024) });
              });
            }""")
            check_steer(call, panes, panes())
            large.unlink()
            assert any(file.stat().st_size > 8 * 1024 * 1024 for file in agent.glob("sessions/*/*.jsonl"))
            before = panes()
            kept = call("run", "--keep", "--task", "exit-after-collection")
            pane = kept["pane"]
            info = herdr("pane", "process-info", "--pane", pane)["process_info"]
            pid = next(p["pid"] for p in info["foreground_processes"]
                       if p["name"] == "pi" and p["pid"] == info["foreground_process_group_id"])
            os.kill(pid, signal.SIGTERM)
            wait(lambda: panes() == before and not Path(f"/proc/{pid}").exists())
            state, = (row for row in call("status") if row["receipt"] == kept["receipt"])
            assert state["resource"] == "gone", state
            call("close", kept["receipt"])
            print("PASS: Herdr tab gone after retained Pi exits", flush=True)
            check_recursive(call, panes, panes())
            # A real child Pi invokes the native CLI; the root never launches Codex.
            before = panes()
            assert call("grant", "--kind", "codex")["status"] == "granted" and panes() == before
            review = call("run", "--task", "tree-review", "--", "--tools", "bash")
            assert json.loads(review["result"])["result"] == "first-ok", review
            second = call("ask", review["receipt"], "--task", "tree-review")
            assert json.loads(second["result"])["result"] == "first-ok", second
            assert call("revoke", "--kind", "codex")["status"] == "revoked"
            denied = call("ask", second["receipt"], "--task", "tree-review")
            assert json.loads(denied["result"])["reason"] == "root_grant_revoked", denied
            call("grant", "--kind", "codex")
            resumed = call("ask", denied["receipt"], "--task", "tree-review")
            assert json.loads(resumed["result"])["result"] == "first-ok" and panes() == before, resumed
            print("PASS: Pi → Pi → Codex root grant, ask, revoke and re-grant", flush=True)
            prior = set(agent.glob("sessions/*/*.jsonl"))
            first = call("run", "--task", "original")
            session, = set(agent.glob("sessions/*/*.jsonl")) - prior
            owner = herdr("pane", "current", "--current")["pane"]
            pane = herdr("tab", "create", "--workspace", owner["workspace_id"], "--no-focus",
                         "--label", "Manual resume", "--cwd", str(cwd))["root_pane"]["pane_id"]
            try:
                herdr("agent", "start", "manual-resume", "--kind", "pi", "--pane", pane, "--", "--session", str(session))
                wait(lambda: herdr("agent", "get", pane)["agent"].get("agent_session", {}).get("value") == str(session))
                result = call("ask", first["receipt"], "--task", "collision", code=1)
                assert result["reason"] == "session_in_use", result
                assert pane in panes() and "collision" not in session.read_text()
            finally:
                herdr("pane", "close", pane)
        finally:
            server.shutdown()


def exercise(kind):
    hd = Path(__file__).resolve().parents[3] / "skills/agent-delegation/scripts/delegate"
    root = Path.home()
    cwd = root / "empty"
    env = request_fixture(root, kind)

    def run(*args, code=0):
        p = subprocess.run([hd, *args], cwd=cwd, env=env, capture_output=True, text=True, timeout=70)
        if p.returncode != code:
            raise RuntimeError(f"{kind}: {args[0]} failed: {json.loads(p.stdout).get('reason')}")
        return json.loads(p.stdout)

    def check(ok, detail):
        if not ok:
            raise RuntimeError(f"{kind}: {detail}")

    refusal = run("run", "--user-requested", "--kind", kind, "--task", "QuotaProbe-" + uuid4().hex, code=1)
    reason = "quota_exhausted" if kind == "codex" else "insufficient_balance"
    check(refusal["status"] == "failed" and refusal["reason"] == reason and refusal["cleanup"] == "closed"
          and "private loopback error" not in json.dumps(refusal), "wrong refusal or cleanup")
    check(all(p["pane_id"] != refusal["pane"] for p in herdr("pane", "list")["panes"]), "refused pane left open")
    job = run("run", "--user-requested", "--kind", kind, "--task", "Verify-" + uuid4().hex)
    check(job["cleanup"] == "closed" and job["result"] == "first-ok", "first turn or cleanup failed")
    check(all(p["pane_id"] != job["pane"] for p in herdr("pane", "list")["panes"]), "pane left after return")
    job = run("run", "--user-requested", "--kind", kind, "--keep", "--async", "--task", "First-" + uuid4().hex)
    pane = job["pane"]
    try:
        deadline = time.monotonic() + 30
        while not any(r["receipt"] == job["receipt"] and r["recovered"] for r in run("pending")):
            check(time.monotonic() < deadline, "first turn completion not recorded")
            time.sleep(.3)
        agent = herdr("agent", "get", pane)["agent"]
        session = session_id(agent["agent_session"])
        check(agent["agent_status"] in ("idle", "done") and agent["agent"] == kind, "no live session")
        info = herdr("pane", "process-info", "--pane", pane)["process_info"]
        cli = next(p for p in info["foreground_processes"] if p["name"] == kind)
        check(not {"exec", "run", "--print", "-p"}.intersection(cli["argv"]), "headless")
        if kind == "codex":
            check("--no-daemon" in cli["argv"], "shared daemon")
        mark = "Followup-" + uuid4().hex
        if kind == "codex":
            # Herdr 0.9.5 may miss codex-cli 0.178.0's working spinner; verify the native rollout directly.
            herdr("agent", "prompt", pane, mark)
            [path] = (root / ".codex/sessions").glob("*/*/*/*-" + session + ".jsonl")
            deadline = time.monotonic() + 20
            while True:
                rows = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
                answers = [r["payload"].get("last_agent_message") for r in rows if r["payload"].get("type") == "task_complete"]
                if mark in path.read_text() and answers == ["first-ok", "second-ok"]:
                    break
                check(time.monotonic() < deadline, "wrong second rollout turn")
                time.sleep(.2)
        else:
            herdr("agent", "prompt", pane, mark, "--wait", "--until", "working", "--timeout", "8000")
            herdr("agent", "wait", pane, "--timeout", "12000")
            raw = subprocess.check_output(["opencode", "export", session, "--pure"], text=True, cwd=cwd, timeout=15)
            messages = json.loads(raw)["messages"]
            check(len(messages) == 4 and mark in json.dumps(messages[2]) and
                  "second-ok" in json.dumps(messages[3]), "wrong second exported turn")
        result = run("collect", job["receipt"])
        check(result["cleanup"] == "kept" and result["session"] == session and result["result"] == "first-ok",
              "receipt changed after takeover")
        child = native_caller(hd, root, cwd, kind, result, "Probe-" + uuid4().hex)
        check(child["result"] == "first-ok", "wrong nested turn")
    finally:
        herdr("pane", "close", pane)
        check(all(p["pane_id"] != pane for p in herdr("pane", "list")["panes"]), "kept pane left open")
    print(f"PASS: {kind} automatic close, second turn, receipt replay and native caller")
