"""Codex and OpenCode interactive acceptance, with isolated state and loopback APIs."""
from contextlib import contextmanager
import http.server
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import threading
import time
import tomllib
from uuid import uuid4

from test_herdr_native import herdr, native_caller, request_fixture, session_id


class Provider(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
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
    (root / ".agents").mkdir()
    (root / ".agents/agent-delegation.json").write_text('{"harnesses":{"codex":{},"opencode":{}}}')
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
        subprocess.run(["herdr", "integration", "install", "opencode"], check=True, env=env, cwd=project)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            yield env
        finally:
            server.shutdown()


def exercise(kind):
    hd = Path(__file__).resolve().parents[3] / "skills/agent-delegation/scripts/delegate"
    root = Path.home()
    cwd = root / "empty"
    env = request_fixture(root, kind)

    def run(*args):
        p = subprocess.run([hd, *args], cwd=cwd, env=env, capture_output=True, text=True, timeout=70)
        if p.returncode:
            raise RuntimeError(f"{kind}: {args[0]} failed: {json.loads(p.stdout).get('reason')}")
        return json.loads(p.stdout)

    def check(ok, detail):
        if not ok:
            raise RuntimeError(f"{kind}: {detail}")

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
