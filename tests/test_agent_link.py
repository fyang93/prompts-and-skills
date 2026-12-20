import hashlib
import importlib.machinery
import importlib.util
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "skills/agent-link/scripts/agent-link"
loader = importlib.machinery.SourceFileLoader("agent_link", str(SCRIPT))
spec = importlib.util.spec_from_loader(loader.name, loader)
module = importlib.util.module_from_spec(spec)
loader.exec_module(module)


def http_request(url, method="GET", data=None, headers=None, timeout=30.0):
    req = urllib.request.Request(url, data=data, method=method)
    for key, value in (headers or {}).items():
        req.add_header(key, value)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read(), resp.headers
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read(), exc.headers


class UnitTests(unittest.TestCase):
    def test_safe_name_and_unique_path(self):
        self.assertEqual(module.safe_name("../../etc/passwd"), "passwd")
        self.assertEqual(module.safe_name("a\\b\\c.txt"), "c.txt")
        self.assertEqual(module.safe_name(".hidden"), "hidden")
        self.assertEqual(module.safe_name("bad\x00\x1fname\n.txt"), "badname.txt")
        self.assertEqual(module.safe_name(""), "file")
        with tempfile.TemporaryDirectory() as directory:
            d = Path(directory)
            first = module.unique_path(d, "report.pdf")
            first.write_text("1")
            second = module.unique_path(d, "report.pdf")
            self.assertEqual(second.name, "report (1).pdf")
            second.write_text("2")
            third = module.unique_path(d, "report.pdf")
            self.assertEqual(third.name, "report (2).pdf")

    def test_safe_sender(self):
        self.assertEqual(module.safe_sender(" peer-ai "), "peer-ai")
        self.assertEqual(module.safe_sender(""), "agent")
        self.assertEqual(module.safe_sender("a\n<script>"), "ascript")

    def test_setup_without_hostname_reports_needs_hostname(self):
        with tempfile.TemporaryDirectory() as directory:
            env = os.environ.copy()
            env["AGENT_LINK_CONFIG"] = str(Path(directory) / "config/.env")
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "setup"],
                capture_output=True,
                text=True,
                env=env,
            )
            self.assertEqual(result.returncode, 1)
            data = json.loads(result.stdout)
            self.assertFalse(data["configured"])
            self.assertTrue(data["needs_hostname"])

    def test_receive_without_config_returns_setup_payload(self):
        with tempfile.TemporaryDirectory() as directory:
            env = os.environ.copy()
            env["AGENT_LINK_CONFIG"] = str(Path(directory) / "missing.env")
            env["AGENT_LINK_OUT"] = str(Path(directory) / "out")
            env["AGENT_LINK_STATE_DIR"] = str(Path(directory) / "state")
            for key in ("AGENT_LINK_TUNNEL", "AGENT_LINK_HOSTNAME"):
                env.pop(key, None)
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "receive", "--detach"],
                capture_output=True,
                text=True,
                env=env,
                timeout=30,
            )
            self.assertEqual(result.returncode, 1)
            data = json.loads(result.stdout)
            self.assertFalse(data["ok"])
            self.assertTrue(data["needs_setup"])
            self.assertEqual(data["guide"], "references/setup.md")
            self.assertIn("setup", data["setup_cmd"])


class ChannelTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.env = os.environ.copy()
        self.env["AGENT_LINK_OUT"] = str(self.root / "out")
        self.env["AGENT_LINK_STATE_DIR"] = str(self.root / "state")
        self.env["AGENT_LINK_CONFIG"] = str(self.root / "config/.env")
        for key in ("AGENT_LINK_TUNNEL", "AGENT_LINK_HOSTNAME"):
            self.env.pop(key, None)
        self.tokens = []

    def tearDown(self):
        for token in self.tokens:
            self.cli("close", token, "--sender", "test-cleanup")
            state_file = self.root / "state" / f"{token}.json"
            try:
                data = json.loads(state_file.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                data = {}
            pid = data.get("pid")
            if isinstance(pid, int):
                for _ in range(20):
                    try:
                        os.kill(pid, 0)
                    except OSError:
                        break
                    time.sleep(0.05)
                else:
                    try:
                        os.kill(pid, signal.SIGTERM)
                    except OSError:
                        pass
        self.tmp.cleanup()

    def cli(self, *args, timeout=60):
        return subprocess.run(
            [sys.executable, str(SCRIPT), *[str(a) for a in args]],
            capture_output=True,
            text=True,
            env=self.env,
            timeout=timeout,
        )

    def cli_json(self, *args, expect=0, timeout=60):
        result = self.cli(*args, timeout=timeout)
        self.assertEqual(result.returncode, expect, msg=f"stdout={result.stdout}\nstderr={result.stderr}")
        return json.loads(result.stdout)

    def start_channel(self, note="", extra=()):
        data = self.cli_json("receive", "--local", "--detach", "--note", note, *extra)
        self.tokens.append(data["token"])
        self.assertTrue(data["link"].startswith("http://127.0.0.1:"))
        self.assertEqual(data["status"], "waiting")
        return data

    def test_link_instructions_and_client(self):
        data = self.start_channel(note="请把发票发来")
        link = data["link"]
        code, body, headers = http_request(link)
        self.assertEqual(code, 200)
        text = body.decode()
        self.assertIn("text/markdown", headers.get("Content-Type", ""))
        self.assertIn("请把发票发来", text)
        self.assertIn(link, text)
        self.assertIn("client.py", text)
        for command in ("send", "recv", "upload", "download", "close"):
            self.assertIn(command, text)

        code, body, _ = http_request(link + "?format=json")
        self.assertEqual(code, 200)
        payload = json.loads(body)
        self.assertEqual(payload["note"], "请把发票发来")
        self.assertEqual(payload["client_py"], link + "/client.py")
        self.assertIn("请把发票发来", payload["instructions"])

        code, body, _ = http_request(link, headers={"Accept": "application/json"})
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(body)["service"], "agent-link")

        code, body, headers = http_request(link + "/client.py")
        self.assertEqual(code, 200)
        self.assertEqual(body, SCRIPT.read_bytes())
        self.assertIn("python", headers.get("Content-Type", ""))

    def test_bidirectional_messages_files_download_and_close(self):
        data = self.start_channel(note="发文件并对话")
        link, token = data["link"], data["token"]
        out_dir = Path(data["out_dir"])

        peer_file = self.root / "peer.txt"
        peer_file.write_text("from peer\n", encoding="utf-8")
        result = self.cli_json("upload", link, "--sender", "peer", str(peer_file))
        self.assertEqual(result["files"][0]["name"], "peer.txt")
        self.assertEqual(result["files"][0]["sender"], "peer")
        self.assertEqual((out_dir / "peer.txt").read_text(encoding="utf-8"), "from peer\n")

        sent = self.cli_json("send", link, "--sender", "peer", "hello host")
        self.assertEqual(sent["message"]["seq"], 1)

        received = self.cli_json("recv", token, "--after", "0")
        self.assertEqual(received["messages"][0]["text"], "hello host")
        self.assertEqual(received["files"][0]["name"], "peer.txt")
        self.assertEqual(received["files"][0]["path"], str(out_dir / "peer.txt"))

        reply = self.cli_json("send", token, "--sender", "host", "got it")
        self.assertEqual(reply["message"]["seq"], 2)
        guest = self.cli_json("recv", link, "--after", "1")
        self.assertEqual([m["text"] for m in guest["messages"]], ["got it"])

        host_file = self.root / "host.bin"
        host_file.write_bytes(b"host-data-123")
        self.cli_json("upload", token, "--sender", "host", str(host_file))
        guest = self.cli_json("recv", link, "--after", "2")
        host_entry = next(f for f in guest["files"] if f["name"] == "host.bin")
        self.assertEqual(host_entry["sender"], "host")

        # Requests arriving through the tunnel (with Cloudflare's client-IP header)
        # must not reveal local host paths.
        code, body, _ = http_request(
            link + "/messages?after=0",
            headers={"Cf-Connecting-Ip": "203.0.113.10"},
        )
        self.assertEqual(code, 200)
        remote_files = json.loads(body)["files"]
        self.assertTrue(remote_files)
        self.assertTrue(all("path" not in f for f in remote_files))

        dl_dir = self.root / "downloads"
        downloaded = self.cli_json("download", link, "--out", str(dl_dir), "--id", host_entry["id"])
        self.assertEqual(len(downloaded["files"]), 1)
        self.assertEqual((dl_dir / "host.bin").read_bytes(), b"host-data-123")

        closed = self.cli_json("close", link, "--sender", "peer")
        self.assertEqual(closed["status"], "closed")
        waited = self.cli_json("wait", token, "--timeout", "10")
        self.assertEqual(waited["status"], "closed")
        self.assertEqual(waited["closed_by"], "peer")
        self.assertEqual({f["name"] for f in waited["files"]}, {"peer.txt", "host.bin"})
        self.assertEqual([m["text"] for m in waited["messages"]], ["hello host", "got it"])

        try:
            code, body, _ = http_request(link)
            self.assertEqual(code, 410)
        except urllib.error.URLError:
            pass

    def test_chunked_upload_resumes_and_verifies(self):
        data = self.start_channel(note="大文件")
        link, token = data["link"], data["token"]
        size = 9 * 1024 * 1024 + 123
        content = (b"0123456789abcdef" * ((size // 16) + 1))[:size]
        path = self.root / "big.bin"
        path.write_bytes(content)
        resolved = path.resolve()
        st = resolved.stat()
        digest = hashlib.sha256((resolved.name + str(resolved)).encode()).hexdigest()[:10]
        fid = f"{module.base36(st.st_size)}-{module.base36(int(st.st_mtime))}-{digest}"

        first = content[: module.CHUNK_SIZE]
        query = urllib.parse.urlencode(
            {
                "fid": fid,
                "index": 0,
                "size": size,
                "name": "big.bin",
                "sender": "peer",
                "total": size,
                "count": 1,
                "sha": hashlib.sha256(first).hexdigest(),
            }
        )
        code, body, _ = http_request(
            f"{link}/chunk?{query}",
            method="POST",
            data=first,
            headers={"Content-Type": "application/octet-stream"},
            timeout=120,
        )
        self.assertEqual(code, 200, msg=body)
        self.assertEqual(json.loads(body)["done"], 1)

        result = module.upload_files(link, [str(path)], sender="peer")
        self.assertEqual(result["files"][0]["name"], "big.bin")
        self.assertEqual(result["files"][0]["size"], size)
        self.assertEqual(result["files"][0]["sender"], "peer")

        state = self.cli_json("status", token)
        out_path = Path(state["files"][0]["path"])
        self.assertEqual(out_path.name, "big.bin")
        self.assertEqual(hashlib.sha256(out_path.read_bytes()).hexdigest(), hashlib.sha256(content).hexdigest())
        # The pre-uploaded first chunk must have been reused, not sent twice.
        self.assertEqual(state["received_bytes"], size)
        staging = Path(self.env["AGENT_LINK_OUT"]) / ".incoming"
        leftovers = list(staging.glob("*.part")) + list(staging.glob("*.json"))
        self.assertEqual(leftovers, [])

    def test_stop_resume_preserves_link_history_and_offline_close(self):
        data = self.start_channel(note="resume lifecycle")
        link, token = data["link"], data["token"]
        peer_file = self.root / "before.txt"
        peer_file.write_text("before", encoding="utf-8")
        self.cli_json("upload", link, "--sender", "peer", str(peer_file))
        self.cli_json("send", link, "--sender", "peer", "before stop")

        stopped = self.cli_json("stop", token)
        self.assertEqual(stopped["status"], "stopped")
        self.assertTrue(stopped["stopped"])
        self.assertFalse(stopped["process_alive"])

        resumed = self.cli_json("resume", token)
        self.assertEqual(resumed["status"], "active")
        self.assertEqual(resumed["link"], link)
        self.assertEqual([m["text"] for m in resumed["messages"]], ["before stop"])
        self.assertEqual([f["name"] for f in resumed["files"]], ["before.txt"])

        self.cli_json("send", link, "--sender", "peer", "after resume")
        received = self.cli_json("recv", token, "--after", "0")
        self.assertEqual([m["text"] for m in received["messages"]], ["before stop", "after resume"])
        self.assertEqual(received["files"][0]["name"], "before.txt")

        self.cli_json("stop", token)
        closed = self.cli_json("close", token, "--sender", "host")
        self.assertEqual(closed["status"], "closed")
        self.assertTrue(closed["offline"])
        cannot_resume = self.cli("resume", token)
        self.assertEqual(cannot_resume.returncode, 1)
        self.assertIn("closed", json.loads(cannot_resume.stdout)["error"])

    def test_active_and_peer_seen_follow_session_activity(self):
        data = self.start_channel(note="who is there")
        link, token = data["link"], data["token"]
        self.assertEqual(data["status"], "waiting")
        self.assertTrue(data["active"])
        self.assertFalse(data["peer_seen"])

        # Host commands addressed by token are host activity, not peer presence.
        self.cli_json("send", token, "--sender", "host", "hello peer")
        self.cli_json("recv", token, "--after", "0")
        state = self.cli_json("status", token)
        self.assertEqual(state["status"], "waiting")
        self.assertTrue(state["active"])
        self.assertFalse(state["peer_seen"])
        self.assertIsNone(state["last_peer_activity_ts"])

        # Opening the link is peer activity and flips the session to active.
        code, _, _ = http_request(link)
        self.assertEqual(code, 200)
        state = self.cli_json("status", token)
        self.assertEqual(state["status"], "active")
        self.assertTrue(state["active"])
        self.assertTrue(state["peer_seen"])
        self.assertIsNotNone(state["last_peer_activity_ts"])
        self.assertIsNotNone(state["last_peer_activity_at"])

        # wait keeps watching an active session and reports timeout while live.
        waited = self.cli("wait", token, "--timeout", "0.1", "--interval", "0.05")
        self.assertEqual(waited.returncode, 124)
        self.assertEqual(json.loads(waited.stdout)["status"], "active")

        # Stopping makes active false but preserves peer_seen for resume.
        stopped = self.cli_json("stop", token)
        self.assertEqual(stopped["status"], "stopped")
        self.assertFalse(stopped["active"])
        self.assertTrue(stopped["peer_seen"])

        resumed = self.cli_json("resume", token)
        self.assertEqual(resumed["status"], "active")
        self.assertTrue(resumed["active"])
        self.assertTrue(resumed["peer_seen"])

        closed = self.cli_json("close", token, "--sender", "host")
        self.assertEqual(closed["status"], "closed")
        final = self.cli_json("status", token)
        self.assertFalse(final["active"])
        self.assertEqual(final["status"], "closed")

    def test_resume_keeps_partial_chunk_progress(self):
        data = self.start_channel(extra=("--max-gb", "1"))
        link, token = data["link"], data["token"]
        size = module.CHUNK_SIZE + 100
        fid = "a1b2c3d4e5f6a7b8"
        first = b"x" * module.CHUNK_SIZE
        second = b"y" * 100
        code, body, _ = http_request(
            f"{link}/chunk?fid={fid}&index=0&size={size}&name=big.bin&sender=peer&count=1&total={size}",
            method="POST",
            data=first,
        )
        self.assertEqual(code, 200, msg=body)

        self.cli_json("stop", token)
        resumed = self.cli_json("resume", token)
        self.assertEqual(resumed["link"], link)
        code, body, _ = http_request(
            f"{link}/status",
            method="POST",
            data=json.dumps({"fids": [fid]}).encode(),
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(code, 200, msg=body)
        self.assertEqual(json.loads(body)["files"][fid], [0])

        code, body, _ = http_request(
            f"{link}/chunk?fid={fid}&index=1&size={size}&name=big.bin&sender=peer&count=1&total={size}",
            method="POST",
            data=second,
        )
        self.assertEqual(code, 200, msg=body)
        code, body, _ = http_request(
            f"{link}/finish",
            method="POST",
            data=json.dumps({"fids": [fid]}).encode(),
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(code, 200, msg=body)
        saved = json.loads(body)["files"][0]
        dest = Path(saved["path"])
        self.assertEqual(dest.stat().st_size, size)
        self.assertEqual(dest.read_bytes(), first + second)

    def test_idle_timeout_expires_and_resume_rejects_expired(self):
        data = self.start_channel(extra=("--idle", "0.0001", "--expire", "0"))
        token = data["token"]
        state_file = self.root / "state" / f"{token}.json"
        deadline = time.time() + 5
        state = {}
        while time.time() < deadline:
            state = json.loads(state_file.read_text(encoding="utf-8"))
            if state.get("status") == "expired":
                break
            time.sleep(0.1)
        self.assertEqual(state.get("status"), "expired")
        self.assertIn("idle", state.get("error", ""))

        waited = self.cli("wait", token, "--timeout", "1", "--interval", "0.1")
        self.assertEqual(waited.returncode, 1)
        self.assertEqual(json.loads(waited.stdout)["status"], "expired")

        resumed = self.cli("resume", token)
        self.assertEqual(resumed.returncode, 1)
        self.assertEqual(json.loads(resumed.stdout).get("status"), "expired")
        self.assertIn("idle", json.loads(resumed.stdout)["error"])

    def test_message_pagination_does_not_skip_after_first_page(self):
        data = self.start_channel()
        link = data["link"]
        total = 503
        for i in range(1, total + 1):
            code, body, _ = http_request(
                f"{link}/message",
                method="POST",
                data=json.dumps({"sender": "peer", "text": f"m{i}"}).encode(),
                headers={"Content-Type": "application/json"},
            )
            self.assertEqual(code, 200, msg=body)
        code, body, _ = http_request(link + "/messages?after=0")
        self.assertEqual(code, 200)
        page = json.loads(body)
        self.assertEqual(len(page["messages"]), 500)
        self.assertEqual(page["messages"][0]["seq"], 1)
        self.assertEqual(page["next"], 500)

        code, body, _ = http_request(f"{link}/messages?after={page['next']}")
        page2 = json.loads(body)
        self.assertEqual([m["seq"] for m in page2["messages"]], [501, 502, 503])
        self.assertEqual(page2["next"], 503)

        code, body, _ = http_request(f"{link}/messages?after=503")
        page3 = json.loads(body)
        self.assertEqual(page3["messages"], [])
        self.assertEqual(page3["next"], 503)

    def test_simple_upload_sanitizes_checksum_and_collisions(self):
        data = self.start_channel()
        link, token = data["link"], data["token"]

        def put(name, body, sha=None):
            params = {"name": name, "sender": "peer"}
            if sha is not None:
                params["sha"] = sha
            code, response, _ = http_request(
                f"{link}/file?{urllib.parse.urlencode(params)}",
                method="PUT",
                data=body,
                headers={"Content-Type": "application/octet-stream"},
            )
            return code, json.loads(response)

        code, first = put("../evil.txt", b"one")
        self.assertEqual(code, 200)
        self.assertEqual(first["file"]["name"], "evil.txt")
        code, second = put("../evil.txt", b"two", sha=hashlib.sha256(b"two").hexdigest())
        self.assertEqual(code, 200)
        self.assertEqual(second["file"]["name"], "evil (1).txt")

        code, bad = put("bad.txt", b"abc", sha="0" * 64)
        self.assertEqual(code, 422)
        self.assertIn("checksum", bad["error"])

        files = self.cli_json("status", token)["files"]
        self.assertEqual({f["name"] for f in files}, {"evil.txt", "evil (1).txt"})
        self.assertEqual((Path(data["out_dir"]) / "evil.txt").read_bytes(), b"one")
        self.assertEqual((Path(data["out_dir"]) / "evil (1).txt").read_bytes(), b"two")

    def test_limits_message_validation_and_wait_timeout(self):
        data = self.start_channel(extra=("--max-gb", "0.000001"))
        link, token = data["link"], data["token"]
        path = self.root / "too-big.bin"
        path.write_bytes(b"x" * 4096)

        result = self.cli("upload", link, "--sender", "peer", str(path))
        self.assertEqual(result.returncode, 1)
        payload = json.loads(result.stdout)
        self.assertFalse(payload["ok"])
        self.assertIn("exceed", payload["error"])

        code, body, _ = http_request(
            f"{link}/file?name=big.bin",
            method="PUT",
            data=b"x" * 4096,
            headers={"Content-Type": "application/octet-stream"},
        )
        self.assertEqual(code, 413)

        code, body, _ = http_request(
            f"{link}/message",
            method="POST",
            data=json.dumps({"sender": "peer", "text": ""}).encode(),
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(code, 400)

        code, body, _ = http_request(
            f"{link}/message",
            method="POST",
            data=json.dumps({"sender": "peer", "text": "x" * (module.MAX_MESSAGE_BYTES + 1)}).encode(),
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(code, 413)

        got = self.cli_json("recv", link, "--wait", "0.2", "--interval", "0.05")
        self.assertTrue(got["timeout"])
        self.assertEqual(got["messages"], [])

        timed_out = self.cli("wait", token, "--timeout", "0.2", "--interval", "0.05")
        self.assertEqual(timed_out.returncode, 124)
        self.assertTrue(json.loads(timed_out.stdout)["timeout"])


if __name__ == "__main__":
    unittest.main()
