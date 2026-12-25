import errno
import fcntl
import hashlib
import io
import importlib.machinery
import importlib.util
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "skills/agent-link/scripts/agent-link"
loader = importlib.machinery.SourceFileLoader("agent_link", str(SCRIPT))
spec = importlib.util.spec_from_loader(loader.name, loader)
module = importlib.util.module_from_spec(spec)
loader.exec_module(module)

REJECTED = (404, 405)
HOST_ROLE = {"X-Agent-Link-Role": "host"}  # Not a privilege: guests can spoof it.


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

    def test_default_receive_ignores_old_settings_and_needs_no_login(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cloudflared = root / "cloudflared"
            cloudflared.write_text(
                "#!/usr/bin/env python3\n"
                "import json, pathlib, sys\n"
                "pathlib.Path(__file__).with_suffix('.args').write_text(json.dumps(sys.argv[1:]))\n"
                "sys.exit('simulated offline tunnel')\n"
            )
            cloudflared.chmod(0o700)
            config = root / ".env"
            original = "AGENT_LINK_HOSTNAME=old.example.com\nAGENT_LINK_TUNNEL=old\n"
            config.write_text(original)
            env = dict(PATH=os.environ["PATH"], HOME=tmp, AGENT_LINK_OUT=str(root / "out"),
                       AGENT_LINK_CLOUDFLARED=str(cloudflared), AGENT_LINK_CONFIG=str(config))
            for old_settings in (False, True):
                if old_settings:
                    env.update(AGENT_LINK_HOSTNAME="old.example.com", AGENT_LINK_TUNNEL="old")
                result = subprocess.run([sys.executable, str(SCRIPT), "receive", "--detach"],
                                        env=env, text=True, capture_output=True, timeout=10)
                self.assertEqual(result.returncode, 1)
                data = json.loads(result.stdout)
                self.assertNotIn("needs_setup", data)
                self.assertIn("simulated offline tunnel", data["error"])
                args = json.loads(cloudflared.with_suffix(".args").read_text())
                self.assertEqual(args[:2], ["tunnel", "--config"])
                self.assertEqual(args[3:-1], ["--no-autoupdate", "--url"])
                self.assertRegex(args[-1], r"^http://127\.0\.0\.1:\d+$")
            self.assertEqual(config.read_text(), original)

    def test_unrelated_cloudflared_ingress_is_not_used_or_modified(self):
        with tempfile.TemporaryDirectory() as home, mock.patch.dict(os.environ, {"HOME": home}, clear=True):
            config = Path(home) / ".cloudflared/config.yml"
            config.parent.mkdir()
            original = "tunnel: other\ningress:\n  - service: http_status:404\n"
            config.write_text(original)
            def launch(cmd, *args):
                self.assertEqual(cmd[2], "--config")
                isolated = Path(cmd[3])
                self.assertEqual(isolated.read_text().strip(), "{}")
                return isolated

            with mock.patch.object(module, "find_cloudflared", return_value="cloudflared"), \
                 mock.patch.object(module, "launch_tunnel", side_effect=launch):
                temporary = module.start_tunnel(1234)
            self.assertFalse(temporary.exists())
            self.assertEqual(config.read_text(), original)

    def test_client_does_not_follow_redirects(self):
        hits = []

        class Redirect(BaseHTTPRequestHandler):
            def do_GET(self):
                hits.append(self.path)
                self.rfile.read(int(self.headers.get("Content-Length") or 0))
                self.send_response(302 if self.path == "/start" else 200)
                self.send_header("Location", "/elsewhere")
                self.send_header("Content-Length", "0")
                self.end_headers()

            do_POST = do_GET

            def log_message(self, *args):
                pass

        server = self.enterContext(HTTPServer(("127.0.0.1", 0), Redirect))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        url = f"http://127.0.0.1:{server.server_port}/start"
        for payload in (None, {"text": "private"}):
            with self.subTest(payload=payload):
                hits.clear()
                try:
                    status, _ = module.http_json(url, payload)
                except (OSError, module.UploadError):
                    status = None
                self.assertNotEqual(status, 200)
                self.assertEqual(hits, ["/start"])

    def test_only_dns_failures_are_retried_for_messages(self):
        req = module.client_request("https://test.trycloudflare.com/session/message", data=b"{}")
        failed = urllib.error.URLError(socket.gaierror("not yet available"))
        with mock.patch.object(module.HTTP, "open", side_effect=[failed, mock.sentinel.ok]), \
             mock.patch.object(time, "sleep"):
            self.assertIs(module.open_http(req, 10), mock.sentinel.ok)
        with mock.patch.object(module.HTTP, "open", side_effect=urllib.error.URLError("timeout")) as post:
            with self.assertRaises(urllib.error.URLError):
                module.open_http(req, 10)
            self.assertEqual(post.call_count, 1)

    def test_public_probe_retries_530_and_checks_the_exact_link(self):
        link = "https://link.example.com/this-channel"
        ready = {"service": "agent-link", "link": link, "deposit_only": True}
        with (
            mock.patch.object(module, "http_json", side_effect=[(530, {}), (200, ready)]) as get,
            mock.patch.object(time, "sleep"),
        ):
            module.wait_for_public_link(link)
        self.assertEqual(get.call_count, 2)
        self.assertNotIn("X-Agent-Link-Role", get.call_args.kwargs.get("headers") or {})
        for wrong in (dict(ready, link="https://link.example.com/another-channel"), dict(ready, deposit_only=False)):
            with mock.patch.object(module, "http_json", return_value=(200, wrong)):
                with self.assertRaises(module.StartupError):
                    module.wait_for_public_link(link)


class UploadFailureTests(unittest.TestCase):
    """Exercise handler I/O failures without relying on actual disk exhaustion."""

    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(mock.patch.dict(os.environ, AGENT_LINK_SESSION_ID="", AGENT_LINK_NOTIFY="0"))
        self.state = module.Session("test", root / "out", root / "parts", None, 1, 0)
        handler = module.make_handler(self.state)
        self.h = handler.__new__(handler)
        self.h.client_address = ("127.0.0.1", 0)
        self.h.json = mock.Mock()
        self.data = b"test-data"
        self.h.headers = {"Content-Length": str(len(self.data))}
        self.h.rfile = io.BytesIO(self.data)
        self.q = dict(fid="abc", index="0", size=str(len(self.data)), name="file",
                      sha=hashlib.sha256(self.data).hexdigest())

    def test_partial_without_done_is_unconfirmed_in_both_restore_paths(self):
        for preload in (False, True):
            with self.subTest(preload=preload):
                staging = self.state.staging / str(preload)
                staging.mkdir(parents=True)
                state = module.Session("test", self.state.out_dir, staging, None, 1, 0)
                (staging / "abc.part").write_bytes(self.data)
                (staging / "abc.json").write_text(json.dumps({
                    "name": "file", "sender": "guest", "size": len(self.data), "chunk": module.CHUNK_SIZE, "sha": {},
                }))
                if preload:
                    state.hydrate(state.snapshot_locked())
                self.assertEqual(state.lookup("abc")["done"], set())
                self.assertEqual(state.lookup("abc")["part"].read_bytes(), self.data)
                self.assertEqual((state.reserved, state.received), (len(self.data), 0))

    def test_simple_interrupted_read_releases_reserved_bytes(self):
        self.h.rfile = mock.Mock()
        self.h.rfile.read.side_effect = [self.data[:3], OSError("interrupted")]
        self.h.upload_simple(self.q)
        self.assertEqual((self.state.received, self.state.reserved), (0, 0))
        self.assertEqual(self.state.incoming_seq, 0)
        self.assertEqual(list(self.state.staging.iterdir()), [])

    def test_raw_and_chunked_share_quota_and_file_publication(self):
        self.state.max_bytes = 2 * len(self.data)
        self.h.upload_simple(self.q)
        self.assertEqual(self.h.json.call_args.args[:2], (200, {"ok": True}))
        self.h.rfile = io.BytesIO(self.data)
        self.h.chunk(self.q)
        self.assertEqual(self.h.json.call_args.args[0], 200)
        self.h.upload_simple(self.q)
        self.assertEqual(self.h.json.call_args.args[0], 413)
        self.h.chunk(dict(self.q, fid="over"))
        self.assertEqual(self.h.json.call_args.args[0], 413)
        self.h.read_json = lambda: {"fids": ["abc", "abc"]}
        self.h.finish_upload()
        self.assertEqual(self.h.json.call_args.args[0], 200)
        self.assertEqual(self.state.incoming_seq, 2)
        self.assertEqual(self.state.received, self.state.reserved)
        first, second = self.state.saved
        self.assertEqual((first["name"], second["name"]), ("file", "file (1)"))
        self.assertEqual(first.keys(), second.keys())
        for entry in self.state.saved:
            self.assertEqual(Path(entry["path"]).read_bytes(), self.data)

    def test_finish_is_scoped_and_partial_batch_is_replayable(self):
        for fid in ("a", "b", "other"):
            self.h.rfile = io.BytesIO(self.data)
            self.h.chunk(dict(self.q, fid=fid))
        self.state.files["other"]["busy"].add(0)
        self.h.read_json = lambda: {"fids": ["a", "b"]}
        rename = Path.rename

        def fail_second(path, dest):
            if path.stem == "b":
                raise OSError("disk full")
            return rename(path, dest)

        with mock.patch.object(Path, "rename", fail_second), mock.patch.object(module, "notify_arrival") as notify:
            self.h.finish_upload()
            self.assertEqual(self.h.json.call_args.args[0], 500)
            notify.assert_called_once_with("file", 1)
        first, = self.state.saved
        with mock.patch.object(module, "notify_arrival") as notify:
            self.h.finish_upload()
            success = self.h.json.call_args
            self.assertEqual(success.args[:2], (200, {"ok": True, "fids": ["a", "b"]}))
            self.assertEqual(self.state.saved[0]["id"], first["id"])
            self.h.finish_upload()
            self.assertEqual(self.h.json.call_args, success)
            notify.assert_called_once_with("file", 1)
        self.assertEqual(len(self.state.saved), 2)
        self.assertEqual(self.state.incoming_seq, 2)
        self.assertEqual(list(self.state.files), ["other"])

    def test_state_failure_keeps_batch_retryable_across_restart(self):
        state = self.state
        state.state_file = state.out_dir.parent / "state.json"
        state.max_bytes = 2 * len(self.data)
        for fid in ("abc", "def"):
            self.h.rfile = io.BytesIO(self.data)
            self.h.chunk(dict(self.q, fid=fid))
        module.write_state(state.state_file, state.snapshot_locked())
        self.h.read_json = lambda: {"fids": ["abc", "def"]}
        with mock.patch.object(module, "write_state", side_effect=OSError("full")), \
                mock.patch.object(module, "queue_receipt") as receipt, \
                mock.patch.object(module, "notify_arrival") as notify:
            self.h.finish_upload()
            self.assertEqual(self.h.json.call_args.args[0], 500)
            receipt.assert_not_called()
            notify.assert_not_called()
        self.assertFalse(state.saved or state.completed or state.incoming_seq)
        self.assertEqual(list(state.out_dir.iterdir()), [])
        state.hydrate(json.loads(state.state_file.read_text()))
        self.assertEqual((state.received, state.reserved), (state.max_bytes, state.max_bytes))
        self.h.finish_upload()
        success = self.h.json.call_args
        self.assertEqual(success.args[:2], (200, {"ok": True, "fids": ["abc", "def"]}))
        state.hydrate(json.loads(state.state_file.read_text()))
        self.h.finish_upload()
        self.assertEqual(self.h.json.call_args, success)
        self.assertEqual((len(state.saved), state.incoming_seq), (2, 2))
        self.assertEqual(list(state.staging.iterdir()), [])

    def test_interrupted_publication_recovers_without_moving_a_committed_file(self):
        state = self.state
        self.h.chunk(self.q)
        state.state_file = state.out_dir.parent / "state.json"
        self.h.read_json = lambda: {"fids": ["abc"]}
        before = state.snapshot_locked()
        # Stop between the rename and state update, without running I/O rollback.
        with mock.patch.object(module, "write_state", side_effect=SystemExit), self.assertRaises(SystemExit):
            self.h.finish_upload()
        state.hydrate(before)
        self.assertEqual(state.received, len(self.data))
        with mock.patch.object(Path, "unlink", side_effect=OSError("cleanup failed")):
            self.h.finish_upload()
        self.assertEqual(self.h.json.call_args.args[0], 200)
        state.hydrate(json.loads(state.state_file.read_text()))
        self.assertEqual((state.reserved, state.received), (len(self.data), len(self.data)))
        self.assertEqual(list(state.out_dir.iterdir()), [state.out_dir / "file"])
        self.assertEqual((state.out_dir / "file").read_bytes(), self.data)

    def test_simple_state_failure_does_not_publish_or_charge(self):
        self.state.state_file = self.state.out_dir.parent / "state.json"
        with mock.patch.object(module, "write_state", side_effect=OSError("full")):
            self.h.upload_simple(self.q)
        self.assertEqual(self.h.json.call_args.args[0], 500)
        self.assertFalse(self.state.saved or self.state.incoming_seq)
        self.assertEqual((self.state.reserved, self.state.received), (0, 0))
        self.assertEqual(list(self.state.out_dir.iterdir()), [])
        self.h.rfile = io.BytesIO(self.data)
        self.h.upload_simple(self.q)
        self.assertEqual(self.h.json.call_args.args[0], 200)
        self.assertEqual(json.loads(self.state.state_file.read_text())["incoming_seq"], 1)

    def test_finish_requires_explicit_nonempty_fids(self):
        self.h.chunk(self.q)
        for body in (b"", b'{"fids":', b"[]", b"null", b"{}", b'{"fids":[]}', b'{"fids":null}',
                     b'{"fid":"abc"}', b'{"sha256":{}}', b'{"fids":["abc"],"sha256":{"other":1}}'):
            with self.subTest(body=body):
                self.h.rfile = io.BytesIO(body)
                self.h.headers["Content-Length"] = str(len(body))
                self.h.finish_upload()
                self.assertEqual(self.h.json.call_args.args[0], 400)
                self.assertFalse(self.state.saved or self.state.incoming_seq)
        valid = b'{"fids":["abc"]}'
        # A truncated body is rejected even when the bytes that arrived parse.
        for length, expected in ((len(valid) + 1, 400), (len(valid), 200)):
            self.h.rfile = io.BytesIO(valid)
            self.h.headers["Content-Length"] = str(length)
            self.h.finish_upload()
            self.assertEqual(self.h.json.call_args.args[0], expected)
        self.assertEqual(self.h.json.call_args.args[1], {"ok": True, "fids": ["abc"]})
        self.assertEqual(self.state.incoming_seq, 1)

    @mock.patch.object(module, "CHUNK_SIZE", 5)
    def test_finish_checks_whole_file_before_publication(self):
        def send(index, data):
            self.h.rfile = io.BytesIO(data)
            self.h.headers["Content-Length"] = str(len(data))
            self.h.chunk(dict(self.q, index=index, sha=hashlib.sha256(data).hexdigest()))

        send(0, self.data[:5])
        send(1, self.data[5:])
        self.state.files["abc"]["part"].write_bytes(self.data[:5] + b"xxxx")
        self.h.read_json = lambda: {"fids": ["abc"], "sha256": {"abc": self.q["sha"]}}
        self.h.finish_upload()
        self.assertEqual(self.h.json.call_args.args[0], 422)
        self.assertEqual(self.state.saved, [])
        self.assertEqual(self.state.incoming_seq, 0)
        self.assertEqual(self.state.files["abc"]["done"], {0})
        self.state.hydrate(self.state.snapshot_locked())
        self.assertEqual(self.state.files["abc"]["done"], {0})
        self.assertEqual((self.state.received, self.state.reserved), (5, len(self.data)))
        send(1, self.data[5:])
        self.h.finish_upload()
        self.assertEqual(self.h.json.call_args.args[0], 200)
        self.assertEqual(Path(self.state.saved[0]["path"]).read_bytes(), self.data)
        self.assertEqual(self.state.received, len(self.data))

    def test_retry_replaces_a_damaged_tail_without_leaving_extra_bytes(self):
        self.h.chunk(self.q)
        self.state.files["abc"]["part"].write_bytes(self.data + b"excess")
        self.h.read_json = lambda: {"fids": ["abc"], "sha256": {"abc": self.q["sha"]}}
        self.h.finish_upload()
        self.assertEqual(self.h.json.call_args.args[0], 422)
        self.h.rfile = io.BytesIO(self.data)
        self.h.chunk(self.q)
        self.h.finish_upload()
        self.assertEqual(self.h.json.call_args.args[0], 200)
        self.assertEqual(Path(self.state.saved[0]["path"]).read_bytes(), self.data)

    def test_stale_checkpoint_cleanup_does_not_hide_committed_file(self):
        self.h.chunk(self.q)
        self.h.read_json = lambda: {"fids": ["abc"]}
        with mock.patch.object(Path, "unlink", side_effect=OSError("cleanup failed")):
            self.h.finish_upload()
        self.assertEqual(self.h.json.call_args.args[0], 200)
        self.assertEqual(self.state.incoming_seq, 1)
        self.assertIsNone(self.state.lookup("abc"))
        self.assertEqual(Path(self.state.saved[0]["path"]).read_bytes(), self.data)

    def test_short_writes_are_completed_before_ack(self):
        write = os.pwrite
        with mock.patch.object(os, "pwrite", lambda fd, buf, pos: write(fd, buf[:3], pos)):
            self.h.chunk(self.q)
        self.assertEqual(self.h.json.call_args.args[0], 200)
        self.h.read_json = lambda: {"fids": ["abc"]}
        self.h.finish_upload()
        self.assertEqual(Path(self.state.saved[0]["path"]).read_bytes(), self.data)
        self.assertEqual(self.state.received, len(self.data))
        self.assertEqual(self.state.incoming_seq, 1)

    def check_retry(self):
        f = self.state.files["abc"]
        self.assertGreaterEqual(self.h.json.call_args.args[0], 500)
        self.assertFalse(f["busy"] or f["done"] or f["sha"])
        self.assertEqual(self.state.received, 0)
        self.assertEqual(json.loads(f["meta"].read_text())["done"], [])
        self.h.rfile = io.BytesIO(self.data)
        self.h.chunk(self.q)
        self.assertEqual(self.h.json.call_args.args[0], 200)
        self.assertEqual(json.loads(f["meta"].read_text())["done"], [0])
        self.assertEqual(self.state.received, len(self.data))

    def test_zero_progress_write_is_retryable(self):
        with mock.patch.object(os, "pwrite", return_value=0):
            self.h.chunk(self.q)
        self.check_retry()

    def test_failed_checkpoint_is_retryable(self):
        save = module.save_meta

        def fail_on_completed_chunk(f):
            if f["done"]:
                raise OSError("no space")
            save(f)

        with mock.patch.object(module, "save_meta", fail_on_completed_chunk):
            self.h.chunk(self.q)
        self.check_retry()


class SessionStateTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.token = module.make_token()
        self.path = root / f"{self.token}.json"
        self.enterContext(mock.patch.dict(os.environ, AGENT_LINK_STATE_DIR=str(root)))
        self.enterContext(mock.patch("sys.stdout", new=io.StringIO()))
        self.enterContext(mock.patch.object(module, "pi_host_ready", return_value=True))
        self.start = self.enterContext(mock.patch.object(module, "start_detached", return_value=0))
        self.kill = self.enterContext(mock.patch.object(os, "kill"))
        self.state = module.Session(self.token, root / "out", root / "parts", None, 1, 0, self.path)
        self.state.set_status("waiting")

    def test_message_and_close_require_durable_state(self):
        server = self.enterContext(module.Server(("127.0.0.1", 0), module.make_handler(self.state)))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        link = f"http://127.0.0.1:{server.server_port}/{self.token}"
        receipt = self.enterContext(mock.patch.object(module, "queue_receipt"))
        notify = self.enterContext(mock.patch.object(module, "notify_arrival"))
        full = OSError(errno.ENOSPC, "disk full")
        with mock.patch.object(os, "replace", side_effect=full):
            message = http_request(link + "/message", "POST", b'{"text":"hello"}')
            try:
                closed = module.main(["close", self.token])
            except OSError:  # The script entry point reports this as a failure.
                closed = 1
        self.assertEqual(message[0], 500)
        self.assertNotEqual(closed, 0)
        receipt.assert_not_called()
        notify.assert_not_called()
        self.assertFalse(self.state.messages or self.state.next_seq or self.state.incoming_seq)
        self.assertFalse(self.state.done.is_set())
        self.assertIsNone(self.state.closed_by)
        self.assertEqual(self.state.status, "active")
        saved = json.loads(self.path.read_text())
        self.assertEqual(saved["messages"], [])
        self.assertNotEqual(saved["status"], "closed")

        self.assertEqual(http_request(link + "/message", "POST", b'{"text":"hello"}')[0], 200)
        self.assertIn(http_request(link + "/close", "POST")[0], REJECTED)
        self.assertFalse(self.state.done.is_set())
        with mock.patch.object(module.HTTP, "open") as http:
            self.assertEqual(module.main(["close", self.token]), 0)
        http.assert_not_called()
        receipt.assert_called_once_with(self.token, "message", 1, 1)
        notify.assert_called_once_with("message", 1)
        saved = json.loads(self.path.read_text())
        msg, = saved["messages"]
        self.assertEqual((msg["seq"], msg["incoming_seq"], saved["incoming_seq"]), (1, 1, 1))
        self.assertEqual(saved["status"], "closed")
        self.assertEqual(module.main(["resume", self.token]), 1)
        self.start.assert_not_called()

    def test_terminal_sessions_never_request_stop_even_while_owner_exits(self):
        owner = module.owner_path(self.path, os.getpid(), self.state.process_birth)
        with owner.open("xb") as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            for status in ("closed", "expired", "stopped", "error"):
                with self.subTest(status=status):
                    self.state.set_status(status)
                    self.assertFalse(module.read_state(self.path)["process_alive"])
                    self.assertEqual(module.main(["stop", self.token]), 0)
            self.assertEqual(owner.read_bytes(), b"")
            self.kill.assert_not_called()

    def test_reused_pid_and_crash_leftovers_do_not_block_resume(self):
        stale = module.owner_path(self.path, os.getpid(), self.state.process_birth)
        stale.touch()
        current = module.owner_path(self.path, os.getpid(), "a" * 32)
        with current.open("xb") as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            self.assertFalse(module.read_state(self.path)["process_alive"])
            self.assertEqual(module.main(["stop", self.token]), 0)
            self.assertEqual(module.main(["resume", self.token]), 0)
            self.start.assert_called_once()
            self.assertEqual((stale.read_bytes(), current.read_bytes()), (b"", b""))
            self.kill.assert_not_called()

    def test_reused_child_pid_cannot_publish_an_old_link(self):
        self.state.link = f"http://127.0.0.1:1/{self.token}"
        self.state.set_status("waiting")
        child = mock.Mock(pid=os.getpid())
        child.poll.return_value = 1
        ready, error = module.wait_child_ready(child, self.path, self.path.with_suffix(".log"))
        self.assertIsNone(ready)
        self.assertTrue(error)

    def test_unverifiable_owner_blocks_stop_and_resume(self):
        owner = module.owner_path(self.path, os.getpid(), self.state.process_birth)
        owner.touch()
        with mock.patch.object(fcntl, "flock", side_effect=PermissionError("denied")):
            self.assertEqual(module.main(["stop", self.token]), 1)
            self.assertEqual(module.main(["resume", self.token]), 1)
        self.assertEqual(owner.read_bytes(), b"")
        self.start.assert_not_called()
        self.kill.assert_not_called()

    def test_unsupported_snapshots_never_probe_owners_or_start_servers(self):
        saved = self.state.snapshot_locked()
        for missing in ("deposit_only", "receipt_session", "process_birth", "expires_ts", "idle_hours"):
            with self.subTest(missing=missing):
                data = dict(saved)
                del data[missing]
                module.write_state(self.path, data)
                before = self.path.read_bytes()
                for command in ("status", "recv", "stop", "resume", "close"):
                    self.assertEqual(module.main([command, self.token]), 1, command)
                self.assertEqual(self.path.read_bytes(), before)
                self.assertEqual(list(self.path.parent.iterdir()), [self.path])
        self.kill.assert_not_called()
        self.start.assert_not_called()

    def test_latest_skips_unsupported_states_and_never_shadows_names(self):
        os.utime(self.path, (1, 1))
        for change in ({"deposit_only": False}, {"status": "done"}, {"process_birth": ""}):
            token = module.make_token()
            data = dict(self.state.snapshot_locked(), token=token, **change)
            module.write_state(self.path.with_name(f"{token}.json"), data)
        self.path.with_name("Bob.json").write_text("{}")
        self.path.with_name(module.make_token() + ".json").write_text("{")
        self.assertIsNone(module.resolve_state_path("Bob"))
        self.assertEqual(module.resolve_state_path(None), self.path)

    def test_obsolete_invocations_are_not_executed(self):
        self.enterContext(mock.patch("sys.stderr", new=io.StringIO()))
        for handler in ("cmd_receive", "cmd_outbound", "cmd_status", "cmd_wait"):
            self.enterContext(mock.patch.object(module, handler, return_value=0))
        for args in (["open"], ["receive", "--quick"], ["status", "--token", self.token],
                     ["wait", "--token", self.token], ["https://example.invalid/" + self.token, "file"]):
            with self.subTest(args=args):
                with self.assertRaises(SystemExit) as error:
                    module.main(args)
                self.assertEqual(error.exception.code, 2)


class LinkFixture(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.env = os.environ.copy()
        self.env["AGENT_LINK_NOTIFY"] = "0"
        self.env["XDG_CACHE_HOME"] = str(self.root / "cache")
        self.env["AGENT_LINK_SESSION_ID"] = "test-session"
        self.env.pop("PI_WAKE_SESSION_ID", None)
        self.env.pop("PI_SESSION_ID", None)
        self.env.pop("PI_CODING_AGENT", None)
        self.env.pop("PI_WAKE_ACTIVE_SESSION", None)
        self.env["AGENT_LINK_OUT"] = str(self.root / "out")
        self.env["AGENT_LINK_STATE_DIR"] = str(self.root / "state")
        # Direct module calls keep their private upload seed here too.
        self.enterContext(mock.patch.dict(
            os.environ, AGENT_LINK_STATE_DIR=self.env["AGENT_LINK_STATE_DIR"]))
        self.tokens = []

    def tearDown(self):
        for token in self.tokens:
            if self.cli("close", token).returncode:
                self.cli("stop", token)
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
        opened = self.cli_json("receive", "--local", "--detach", "--note", note, *extra)
        self.tokens.append(opened["token"])
        self.assertNotIn("send_cmd", opened)
        data = {**self.cli_json("status", opened["token"]), **opened}
        self.assertTrue(data["link"].startswith("http://127.0.0.1:"))
        self.assertIn(data["link"], opened["message"])
        for command in ("status", "wait"):
            self.assertTrue(opened[command + "_cmd"].endswith(f" {command} {opened['token']}"))
        return data

    def resume_channel(self, token, timeout=60):
        resumed = self.cli_json("resume", token, timeout=timeout)
        self.assertNotIn("send_cmd", resumed)
        return {**self.cli_json("status", token), **resumed}

    def saved_file(self, token, fid):
        entry, = [f for f in self.cli_json("status", token)["files"] if f.get("fid") == fid]
        return entry


class ChannelTests(LinkFixture):
    @unittest.skipUnless(os.environ.get("AGENT_LINK_LIVE_TEST") == "1", "opens public Quick Tunnels")
    def test_public_quick_tunnel_and_resume(self):
        self.env["HOME"] = str(self.root)
        start = time.monotonic()
        invitation = self.cli_json("receive", "--detach", "--note", "live test", timeout=150)
        created_at = time.monotonic()
        token = invitation["token"]
        self.tokens.append(token)
        self.assertNotIn("send_cmd", invitation)
        opened = self.cli_json("status", token)
        link = opened["link"]
        print(f"verified invitation: {created_at - start:.2f}s; reuse: {time.monotonic() - created_at:.2f}s", flush=True)
        self.assertEqual(opened["message"], invitation["message"])
        self.assertTrue(opened["active"])
        self.assertEqual(opened["mode"], "quick")
        self.assertFalse(opened["peer_seen"])
        self.assertRegex(link, r"^https://[a-z0-9-]+\.trycloudflare\.com/" + token + "$")
        self.assertIn(link, invitation["message"])
        self.assertIn("live test", invitation["message"])

        def request(path, method="GET", body=None):
            req = module.client_request(link + path, method=method, data=body)
            with module.open_http(req, 15) as resp:
                return resp.status, resp.read()

        instructions = request("")[1]
        self.assertIn(b"/message", instructions)
        self.assertNotIn(b"live test", instructions)
        code, body = request("/message", "POST", b'{"text":"before restart"}')
        self.assertEqual((code, json.loads(body)), (200, {"ok": True}))
        self.assertEqual(self.cli_json("recv", token)["messages"][0]["text"], "before restart")
        code, body = request("/file?name=hello.txt", "PUT", b"hello")
        self.assertEqual((code, json.loads(body)), (200, {"ok": True}))
        self.cli_json("stop", token)
        resumed = self.resume_channel(token, timeout=150)
        self.assertEqual(resumed["mode"], "quick")
        self.assertTrue(resumed["link_changed"])
        self.assertNotEqual(resumed["link"], link)
        self.assertIn(resumed["link"], resumed["message"])
        self.assertEqual(resumed["token"], token)
        self.assertEqual(resumed["expires_ts"], opened["expires_ts"])
        self.assertEqual(resumed["messages"][0]["text"], "before restart")
        self.cli_json("send", resumed["link"], "after restart")
        received = self.cli_json("recv", token, "--after", "1")
        self.assertEqual(received["messages"][0]["text"], "after restart")
        self.assertEqual(Path(received["files"][0]["path"]).read_bytes(), b"hello")

    def test_link_instructions_are_deposit_only_and_hide_the_note(self):
        note = "请把发票发来"
        data = self.start_channel(note=note)
        link = data["link"]
        code, body, headers = http_request(link)
        self.assertEqual(code, 200)
        text = body.decode()
        self.assertIn("text/markdown", headers.get("Content-Type", ""))
        self.assertIn(link, text)
        self.assertNotIn("client.py", text)
        self.assertNotIn("python", text.lower())
        self.assertEqual(data["message"].count("\n"), 0)
        self.assertIn(note, data["message"])
        self.assertNotIn(note, text)
        for endpoint in ("message", "file", "begin", "chunk", "status", "finish"):
            self.assertIn(f"{link}/{endpoint}", text)
        for endpoint in ("messages", "files", "file?id=", "close"):
            self.assertNotIn(f"{link}/{endpoint}", text)

        for url, headers in ((link + "?format=json", {}), (link, {"Accept": "application/json"})):
            code, body, _ = http_request(url, headers=headers)
            self.assertEqual(code, 200)
            payload = json.loads(body)
            self.assertEqual((payload["service"], payload["link"]), ("agent-link", link))
            self.assertNotIn("note", payload)
            self.assertNotIn("client_py", payload)
            self.assertNotIn(note, json.dumps(payload, ensure_ascii=False))

        self.assertEqual(http_request(link + "/client.py")[0], 404)

    def test_default_link_supports_large_files_without_a_total_quota(self):
        link = self.start_channel()["link"]
        code, body, _ = http_request(link + "?format=json")
        self.assertEqual(code, 200)
        info = json.loads(body)
        self.assertIsNone(info["max_bytes"])
        limit = 50 * 1024**3
        self.assertEqual(info["max_file_bytes"], limit)
        self.assertIn("Total upload limit: unlimited", info["instructions"])
        self.assertIn("Per-file limit: 50 GiB", info["instructions"])
        self.assertNotIn("95 MB", info["instructions"])

        code, body, _ = http_request(link + "/begin", "POST", b"{}")
        self.assertEqual(code, 200)
        begin = json.loads(body)
        self.assertIsNone(begin["maxBytes"])
        self.assertEqual(begin["maxFileBytes"], info["max_file_bytes"])

        # Reserve exactly 50 GiB with one chunk of a sparse file. Another file
        # must still fit: the cap applies to each file, not their combined size.
        chunk_size = begin["chunkSize"]
        last = limit // chunk_size - 1
        url = f"{link}/chunk?fid=large&index={last}&size={limit}&name=large.bin"
        code, body, _ = http_request(url, "PUT", b"x" * chunk_size)
        self.assertEqual(code, 200, body)
        self.assertEqual(json.loads(body), {"done": 1, "chunks": last + 1})
        self.assertEqual(http_request(link + "/file?name=more", "PUT", b"x")[0], 200)

    def test_oversized_file_rejected_by_both_endpoints_and_client(self):
        link = self.start_channel()["link"]
        size = 50 * 1024**3 + 1
        last = (size - 1) // module.CHUNK_SIZE
        url = f"{link}/chunk?fid=over&index={last}&size={size}&name=over.bin"
        self.assertEqual(http_request(url, "PUT", b"x")[0], 413)
        headers = {"Content-Length": str(size)}
        self.assertEqual(http_request(link + "/file?name=over", "PUT", b"", headers)[0], 413)

        path = self.root / "over.bin"
        with path.open("wb") as f:
            f.truncate(size)
        with self.assertRaisesRegex(module.UploadError, "50 GiB"):
            module.upload_files(link, [str(path)])

    def test_raw_upload_identifies_client_and_spoofed_role_is_still_incoming(self):
        data = self.start_channel()
        link, token = data["link"], data["token"]
        with mock.patch.object(module.HTTP, "open", wraps=module.HTTP.open) as requests:
            response = module.http_json(link + "/file?name=test.txt", method="PUT", raw=b"test", headers=HOST_ROLE)
        self.assertEqual(response, (200, {"ok": True}))
        self.assertRegex(requests.call_args.args[0].get_header("User-agent", ""), r"^agent-link/")
        self.assertEqual(http_request(link + "/message", "POST", b'{"text":"hi","sender":"host"}', HOST_ROLE)[0], 200)
        state = self.cli_json("status", token)
        self.assertTrue(state["peer_seen"])
        self.assertEqual(state["incoming_seq"], 2)
        incoming = self.cli_json("wait", token, "--incoming", "--timeout", "0")
        self.assertEqual((len(incoming["messages"]), len(incoming["files"])), (1, 1))
        self.assertEqual(len(list((self.root / "cache/pi-wake/inbox/test-session").glob("*.json"))), 2)

    def test_raw_http_guest_can_only_deposit(self):
        note = "私下说明-XYZ"
        data = self.start_channel(note=note)
        link, token = data["link"], data["token"]
        out_dir = Path(data["out_dir"])

        code, body, _ = http_request(link + "/message", "POST", '{"sender":"peer","text":"message-body-XYZ"}'.encode())
        self.assertEqual((code, json.loads(body)), (200, {"ok": True}))
        code, body, _ = http_request(link + "/file?name=peer-secret.txt&sender=peer", "PUT", b"file-body-XYZ\n")
        self.assertEqual((code, json.loads(body)), (200, {"ok": True}))

        received = self.cli_json("recv", token)
        message, = received["messages"]
        entry, = received["files"]
        self.assertEqual((message["seq"], message["sender"], message["text"]), (1, "peer", "message-body-XYZ"))
        self.assertEqual((entry["name"], entry["sender"]), ("peer-secret.txt", "peer"))
        self.assertEqual(entry["path"], str(out_dir / "peer-secret.txt"))
        self.assertEqual(Path(entry["path"]).read_bytes(), b"file-body-XYZ\n")
        file_id = self.cli_json("status", token)["files"][0]["id"]

        # Neither loopback access, a spoofed role nor a known file ID grants reads.
        private = (note, "message-body-XYZ", "peer-secret.txt", "file-body-XYZ", str(out_dir), file_id)
        paths = ("/messages", "/messages?after=0&wait=0", "/file", f"/file?id={file_id}", "/files", "/status")
        for headers in ({}, HOST_ROLE, {"Cf-Connecting-Ip": "203.0.113.10"}):
            for method, path in [(m, p) for m in ("GET", "HEAD") for p in paths] + [("POST", "/close")]:
                with self.subTest(method=method, path=path, headers=headers):
                    code, body, response_headers = http_request(link + path, method, headers=headers)
                    self.assertIn(code, REJECTED)
                    for secret in private:
                        self.assertNotIn(secret, body.decode() + str(response_headers))
            for path in ("", "?format=json"):
                body = http_request(link + path, headers=headers)[1].decode()
                for secret in private:
                    self.assertNotIn(secret, body)
        self.assertTrue(self.cli_json("status", token)["active"])

        closed = self.cli_json("close", token)
        self.assertEqual(closed["status"], "closed")
        waited = self.cli_json("wait", token, "--timeout", "10")
        self.assertEqual(waited["status"], "closed")
        self.assertFalse(waited["process_alive"])
        self.assertEqual([f["name"] for f in waited["files"]], ["peer-secret.txt"])
        self.assertEqual([m["text"] for m in waited["messages"]], ["message-body-XYZ"])
        self.assertEqual(Path(entry["path"]).read_bytes(), b"file-body-XYZ\n")
        try:
            self.assertEqual(http_request(link)[0], 410)
        except urllib.error.URLError:
            pass

    def test_cli_separates_guest_link_from_host_token(self):
        data = self.start_channel()
        link, token = data["link"], data["token"]
        source = self.root / "peer.txt"
        source.write_bytes(b"from peer")
        self.assertTrue(self.cli_json("send", link, "--sender", "peer", "hello")["ok"])
        result = self.cli_json("upload", link, "--sender", "peer", source)
        before = self.cli_json("status", token)
        entry, = before["files"]
        self.assertEqual(result, {"ok": True, "files": [{
            "name": "peer.txt", "size": 9, "sender": "peer",
            "sha256": hashlib.sha256(b"from peer").hexdigest(), "fid": entry["fid"],
        }]})
        for args in (("send", token, "reply"), ("upload", token, source),
                     ("recv", link), ("close", link), ("download", link)):
            with self.subTest(command=args[0]):
                self.assertNotEqual(self.cli(*args).returncode, 0)
        after = self.cli_json("status", token)
        self.assertTrue(after["active"])
        for key in ("messages", "files", "incoming_seq"):
            self.assertEqual(after[key], before[key])

    def test_private_state_and_finish_retry_after_lost_response_and_restart(self):
        state = Path(self.env["AGENT_LINK_STATE_DIR"])
        state.mkdir()
        state.chmod(0o755)
        old_mask = os.umask(0)
        try:
            data = self.start_channel()
        finally:
            os.umask(old_mask)
        link, token = data["link"], data["token"]
        self.assertEqual(state.stat().st_mode & 0o777, 0o700)
        for suffix in ("json", "log"):
            self.assertEqual((state / f"{token}.{suffix}").stat().st_mode & 0o777, 0o600)
        source = self.root / "file.bin"
        source.write_bytes(b"first")
        digest = hashlib.sha256(b"first").hexdigest()
        original_time = source.stat().st_mtime_ns
        post = module.http_json
        finishes = []

        def lose_first_reply(url, payload=None, **kwargs):
            result = post(url, payload, **kwargs)
            if url.endswith("/finish"):
                finishes.append((payload, result))
                if len(finishes) == 1:
                    raise ConnectionResetError("lost reply")
            return result

        with mock.patch.object(module, "http_json", lose_first_reply), mock.patch.object(time, "sleep"):
            uploaded, = module.upload_files(link, [str(source)])["files"]
        self.assertEqual(len(finishes), 2)
        self.assertEqual(finishes[0], finishes[1])
        payload, response = finishes[0]
        fid, = payload["fids"]
        self.assertEqual(payload["sha256"], {fid: digest})
        self.assertEqual(response, (200, {"ok": True, "fids": [fid]}))
        self.assertEqual((uploaded["fid"], uploaded["sha256"]), (fid, digest))

        self.cli_json("stop", token)
        (state / f"{token}.log").chmod(0o644)
        self.cli_json("resume", token)
        self.assertEqual((state / f"{token}.log").stat().st_mode & 0o777, 0o600)
        code, chunks = post(link + "/status", {"fids": [fid, "unknown"]})
        self.assertEqual((code, chunks["files"]), (200, {fid: [0]}))
        self.assertEqual(chunks.keys() - {"ok"}, {"files"})
        self.assertEqual(post(link + "/finish", {"fids": [fid]}), response)
        self.assertEqual(http_request(link + f"/chunk?fid={fid}&size=5&index=0", "PUT", b"other")[0], 409)
        snapshot = self.cli_json("status", token)
        self.assertEqual((len(snapshot["files"]), snapshot["incoming_seq"], snapshot["received_bytes"]), (1, 1, 5))

        # Same path, size and mtime, but a new version: never reuse its FID.
        source.write_bytes(b"other")
        os.utime(source, ns=(original_time, original_time))
        replacement = self.cli_json("upload", link, source)["files"][0]
        self.assertNotEqual(replacement["fid"], fid)
        self.assertEqual(Path(self.saved_file(token, replacement["fid"])["path"]).read_bytes(), b"other")
        self.assertEqual(Path(self.saved_file(token, fid)["path"]).read_bytes(), b"first")

    def test_upload_fid_is_private_stable_and_version_specific(self):
        link = "https://link.example.com/channel"
        path = (self.root / "file.bin").resolve()
        sha = hashlib.sha256(b"first").hexdigest()
        args = (link, path, "peer", sha)
        fid = module.upload_fid(*args)
        self.assertTrue(module.FID_RE.fullmatch(fid))
        self.assertGreaterEqual(len(fid), 22)  # At least 128 bits in base64url.
        self.assertNotIn(sha, fid)
        self.assertEqual(module.upload_fid(*args), fid)  # Needed to resume.
        variants = {
            module.upload_fid(link + "2", path, "peer", sha),
            module.upload_fid(link, path.with_name("other.bin"), "peer", sha),
            module.upload_fid(link, path, "someone", sha),
            module.upload_fid(link, path, "peer", hashlib.sha256(b"other").hexdigest()),
        }
        self.assertEqual(len(variants | {fid}), 5)
        state = Path(self.env["AGENT_LINK_STATE_DIR"])
        self.assertEqual(state.stat().st_mode & 0o077, 0)
        files = [p for p in state.rglob("*") if p.is_file()]
        self.assertTrue(files)
        for file in files:
            self.assertEqual(file.stat().st_mode & 0o077, 0, file)
        # Knowing all inputs is not enough without this machine's seed.
        with mock.patch.dict(os.environ, AGENT_LINK_STATE_DIR=str(self.root / "elsewhere")):
            self.assertNotEqual(module.upload_fid(*args), fid)

    def test_raw_fids_work_but_are_never_probed_by_the_client(self):
        source = self.root / "report.bin"
        source.write_bytes(b"new")
        guest_fid = "independent-guest-upload"
        post = module.http_json
        for published in (False, True):
            with self.subTest(published=published):
                data = self.start_channel(extra=("--max-gb", str(6 / 1024**3)))
                link, token = data["link"], data["token"]
                self.assertEqual(http_request(link + f"/chunk?fid={guest_fid}&size=3&index=0", "PUT", b"old")[0], 200)
                finish = lambda: post(link + "/finish", {"fids": [guest_fid]})
                success = (200, {"ok": True, "fids": [guest_fid]})
                if published:
                    self.assertEqual(finish(), success)
                requests = []

                def record(url, payload=None, **kwargs):
                    requests.append(url + json.dumps(payload))
                    return post(url, payload, **kwargs)

                with mock.patch.object(module, "http_json", record):
                    uploaded, = module.upload_files(link, [str(source)])["files"]
                self.assertTrue(requests)
                self.assertFalse([r for r in requests if guest_fid in r])
                self.assertNotEqual(uploaded["fid"], guest_fid)
                self.assertEqual(finish(), success)
                self.assertEqual(Path(self.saved_file(token, uploaded["fid"])["path"]).read_bytes(), b"new")
                self.assertEqual(Path(self.saved_file(token, guest_fid)["path"]).read_bytes(), b"old")
                state = self.cli_json("status", token)
                self.assertEqual((state["received_bytes"], state["incoming_seq"]), (6, 2))
                self.assertEqual(list(Path(data["staging"]).iterdir()), [])

    def test_chunked_upload_resumes_and_verifies(self):
        data = self.start_channel(note="大文件")
        link, token = data["link"], data["token"]
        size = 9 * 1024 * 1024 + 123
        content = (b"0123456789abcdef" * ((size // 16) + 1))[:size]
        digest = hashlib.sha256(content).hexdigest()
        path = self.root / "big.bin"
        path.write_bytes(content)
        fid = module.upload_fid(link, path.resolve(), "peer", digest)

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
            method="PUT",
            data=first,
            headers={"Content-Type": "application/octet-stream"},
            timeout=120,
        )
        self.assertEqual(code, 200, msg=body)
        self.assertEqual(json.loads(body)["done"], 1)

        post = module.http_json
        sent = []

        def record(url, *args, **kwargs):
            parsed = urllib.parse.urlparse(url)
            if parsed.path.endswith("/chunk"):
                sent.append(urllib.parse.parse_qs(parsed.query)["index"])
            return post(url, *args, **kwargs)

        with mock.patch.object(module, "http_json", record):
            uploaded, = module.upload_files(link, [str(path)], sender="peer")["files"]
        # The pre-uploaded first chunk must be reused, not sent twice.
        self.assertEqual(sent, [["1"]])
        self.assertEqual(uploaded, {"name": "big.bin", "size": size, "sender": "peer",
                                    "sha256": digest, "fid": fid})

        state = self.cli_json("status", token)
        entry, = state["files"]
        out_path = Path(entry["path"])
        self.assertEqual((out_path.name, entry["fid"], entry["sha256"]), ("big.bin", fid, digest))
        self.assertEqual(hashlib.sha256(out_path.read_bytes()).hexdigest(), digest)
        self.assertEqual(state["received_bytes"], size)
        staging = Path(data["staging"])
        leftovers = list(staging.glob("*.part")) + list(staging.glob("*.json"))
        self.assertEqual(leftovers, [])

    def test_stop_resume_preserves_link_history_and_offline_close(self):
        data = self.start_channel(note="resume lifecycle", extra=("--parallel", "2", "--idle", "3", "--expire", "9"))
        link, token = data["link"], data["token"]
        peer_file = self.root / "before.txt"
        peer_file.write_text("before", encoding="utf-8")
        self.cli_json("upload", link, "--sender", "peer", str(peer_file))
        self.cli_json("send", link, "--sender", "peer", "before stop")

        stopped = self.cli_json("stop", token)
        self.assertEqual(stopped["status"], "stopped")
        self.assertTrue(stopped["stopped"])
        self.assertFalse(stopped["process_alive"])

        resumed = self.resume_channel(token)
        self.assertEqual(resumed["status"], "active")
        self.assertNotEqual(resumed["process_birth"], data["process_birth"])
        self.assertEqual(resumed["link"], link)
        self.assertFalse(resumed["link_changed"])
        self.assertEqual((resumed["parallel"], resumed["idle_hours"]), (2, 3))
        self.assertEqual(resumed["idle_expires_ts"] - resumed["last_activity_ts"], 3 * 3600)
        for key in ("message", "max_bytes", "parallel", "idle_hours", "expires_ts"):
            self.assertEqual(resumed[key], data[key], key)
        self.assertEqual([m["text"] for m in resumed["messages"]], ["before stop"])
        self.assertEqual([f["name"] for f in resumed["files"]], ["before.txt"])

        self.cli_json("send", link, "--sender", "peer", "after resume")
        received = self.cli_json("recv", token, "--after", "0")
        self.assertEqual([m["text"] for m in received["messages"]], ["before stop", "after resume"])
        self.assertEqual(received["files"][0]["name"], "before.txt")

        self.cli_json("stop", token)
        closed = self.cli_json("close", token)
        self.assertEqual(closed["status"], "closed")
        final = self.cli_json("status", token)
        self.assertEqual([m["text"] for m in final["messages"]], ["before stop", "after resume"])
        self.assertTrue(Path(final["files"][0]["path"]).exists())
        cannot_resume = self.cli("resume", token)
        self.assertEqual(cannot_resume.returncode, 1)
        self.assertIn("closed", json.loads(cannot_resume.stdout)["error"])

    def test_active_and_peer_seen_follow_session_activity(self):
        data = self.start_channel(note="who is there")
        link, token = data["link"], data["token"]
        self.assertEqual(data["status"], "waiting")
        self.assertTrue(data["active"])
        self.assertFalse(data["peer_seen"])

        # Reading the local inbox is not peer presence.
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

        resumed = self.resume_channel(token)
        self.assertEqual(resumed["status"], "active")
        self.assertTrue(resumed["active"])
        self.assertTrue(resumed["peer_seen"])

        closed = self.cli_json("close", token)
        self.assertEqual(closed["status"], "closed")
        final = self.cli_json("status", token)
        self.assertFalse(final["active"])
        self.assertEqual(final["status"], "closed")

    def test_resume_keeps_partial_chunk_progress(self):
        size = module.CHUNK_SIZE + 100
        data = self.start_channel(extra=("--max-gb", str((size + 3) / 1024**3)))
        link, token = data["link"], data["token"]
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
        other = self.start_channel()
        self.assertEqual(self.cli_json("status", token)["token"], token)
        self.cli_json("stop", other["token"])
        self.assertEqual(self.resume_channel(other["token"])["received_bytes"], 0)

        resumed = self.resume_channel(token)
        self.assertEqual(resumed["link"], link)
        # The full partial file must count before any request looks up its FID.
        self.assertEqual(resumed["max_bytes"], size + 3)
        self.assertEqual(resumed["received_bytes"], len(first))
        self.assertEqual(http_request(link + "/file?name=over", "PUT", b"four")[0], 413)
        self.assertEqual(http_request(link + "/file?name=fits", "PUT", b"ack")[0], 200)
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
        self.assertEqual(json.loads(body), {"ok": True, "fids": [fid]})
        dest = Path(self.saved_file(token, fid)["path"])
        self.assertEqual(dest.stat().st_size, size)
        self.assertEqual(dest.read_bytes(), first + second)

    def test_resume_keeps_total_upload_limit(self):
        data = self.start_channel(extra=("--max-gb", str(1024 / 1024**3)))
        url = data["link"] + "/file?name=a.bin"
        self.assertEqual(http_request(url, "PUT", b"a" * 800)[0], 200)
        self.cli_json("stop", data["token"])
        self.cli_json("resume", data["token"])
        self.assertEqual(http_request(url, "PUT", b"b" * 800)[0], 413)
        self.assertEqual(http_request(url, "PUT", b"b" * 224)[0], 200)

    def test_live_owner_wins_over_stale_idle_deadline(self):
        data = self.start_channel(extra=("--idle", "0.0006"))
        token = data["token"]
        for _ in range(5):
            time.sleep(0.65)
            self.assertEqual(http_request(data["link"])[0], 200)
        self.assertTrue(self.cli_json("status", token)["active"])
        self.assertIn("running", self.cli_json("resume", token, expect=1)["error"])
        self.assertEqual(self.cli_json("status", token)["status"], "active")

    def test_stopped_expiry_agrees_for_status_wait_and_resume(self):
        for key in ("expires_ts", "idle_expires_ts"):
            token = self.start_channel()["token"]
            self.cli_json("stop", token)
            path = self.root / "state" / (token + ".json")
            snapshot = json.loads(path.read_text())
            snapshot[key] = time.time() - 1
            path.write_text(json.dumps(snapshot))
            for cmd in ("status", "wait", "resume"):
                data = self.cli_json(cmd, token, expect=0 if cmd == "status" else 1)
                self.assertEqual(data["status"], "expired")
                self.assertIn("idle" if key.startswith("idle") else "expired", data["error"])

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
        link, token = data["link"], data["token"]
        total = 503
        for i in range(1, total + 1):
            code, body, _ = http_request(
                f"{link}/message",
                method="POST",
                data=json.dumps({"sender": "peer", "text": f"m{i}"}).encode(),
                headers={"Content-Type": "application/json"},
            )
            self.assertEqual(code, 200, msg=body)
        page = self.cli_json("recv", token, "--after", "0")
        self.assertEqual(len(page["messages"]), 500)
        self.assertEqual(page["messages"][0]["seq"], 1)
        self.assertEqual(page["next"], 500)

        page2 = self.cli_json("recv", token, "--after", page["next"])
        self.assertEqual([m["seq"] for m in page2["messages"]], [501, 502, 503])
        self.assertEqual(page2["messages"][-1]["text"], "m503")
        self.assertEqual(page2["next"], 503)

        page3 = self.cli_json("recv", token, "--after", "503")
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

        # The guest is not told the sanitized or deduplicated name.
        self.assertEqual(put("../evil.txt", b"one"), (200, {"ok": True}))
        self.assertEqual(put("../evil.txt", b"two", sha=hashlib.sha256(b"two").hexdigest()), (200, {"ok": True}))

        code, bad = put("bad.txt", b"abc", sha="0" * 64)
        self.assertEqual(code, 422)
        self.assertIn("checksum", bad["error"])

        files = self.cli_json("status", token)["files"]
        self.assertEqual({f["name"]: f["sha256"] for f in files}, {
            "evil.txt": hashlib.sha256(b"one").hexdigest(),
            "evil (1).txt": hashlib.sha256(b"two").hexdigest(),
        })
        self.assertEqual((Path(data["out_dir"]) / "evil.txt").read_bytes(), b"one")
        self.assertEqual((Path(data["out_dir"]) / "evil (1).txt").read_bytes(), b"two")

    def test_recv_waits_for_files_and_messages(self):
        data = self.start_channel()
        link, token = data["link"], data["token"]
        with ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(self.cli_json, "recv", token, "--wait", "20")
            time.sleep(0.7)
            self.assertFalse(pending.done())
            self.assertEqual(http_request(link + "/file?name=example", "PUT", b"bytes")[0], 200)
            first = pending.result(timeout=10)
            self.assertNotIn("timeout", first)
            self.assertEqual((first["next"], first["next_files"]), (0, 1))
            self.assertEqual(first["files"][0]["name"], "example")
            self.assertEqual(Path(first["files"][0]["path"]).read_bytes(), b"bytes")
            pending = pool.submit(self.cli_json, "recv", token, "--after", "0", "--after-files", "1", "--wait", "20")
            time.sleep(0.7)
            self.assertFalse(pending.done())
            self.assertEqual(http_request(link + "/message", "POST", b'{"text":"done"}')[0], 200)
            second = pending.result(timeout=10)
            self.assertEqual((second["next"], second["next_files"]), (1, 1))
            self.assertEqual(second["messages"][0]["text"], "done")
            idle = self.cli_json("recv", token, "--after", "1", "--after-files", "1", "--wait", "0.1")
            self.assertTrue(idle["timeout"])
            self.assertEqual((idle["next"], idle["next_files"]), (1, 1))

    def test_incoming_wait_and_desktop_notification(self):
        notifications = self.root / "calls"
        stub = self.root / "notify-send"
        stub.write_text("#!/usr/bin/env python3\nimport sys\nfrom pathlib import Path\n"
                        "with Path(__file__).with_name('calls').open('a') as f: print(sys.argv[1:], file=f)\n")
        stub.chmod(0o700)
        self.env.update(AGENT_LINK_NOTIFY="1", PATH=str(self.root) + os.pathsep + self.env["PATH"])
        data = self.start_channel()
        token, link = data["token"], data["link"]
        source = self.root / "private.txt"
        source.write_text("private contents")
        http_request(link)
        self.cli_json("wait", token, "--incoming", "--timeout", "0", expect=124)
        self.assertFalse(notifications.exists())

        with subprocess.Popen([sys.executable, str(SCRIPT), "wait", token, "--incoming",
                               "--timeout", "5", "--interval", "0.05"],
                              env=self.env, stdout=subprocess.PIPE, text=True) as watcher:
            time.sleep(0.2)
            self.assertIsNone(watcher.poll())
            code, _, _ = http_request(link + "/file?name=private.png", "PUT", b"data")
            self.assertEqual(code, 200)
            result = json.loads(watcher.communicate(timeout=3)[0])
        self.assertEqual(result["next"], 1)
        self.assertEqual(result["messages"], [])
        self.assertEqual(Path(result["files"][0]["path"]).read_bytes(), b"data")
        self.assertIn("uploaded_at", result["files"][0])
        received = self.cli_json("recv", token, "--wait", "0.2")
        self.assertNotIn("timeout", received)
        self.assertEqual((received["next"], received["next_files"]), (0, 1))
        self.cli_json("stop", token)
        self.cli_json("resume", token)
        self.cli_json("wait", token, "--incoming", "--after", "1", "--timeout", "0", expect=124)
        self.cli_json("send", link, "private message")
        self.cli_json("upload", link, source)
        # Closing stops the server, so let its last desktop alert go out first.
        for _ in range(60):
            if notifications.exists() and len(notifications.read_text().splitlines()) == 3:
                break
            time.sleep(0.05)
        self.cli_json("close", token)
        result = self.cli_json("wait", token, "--incoming", "--after", "1")
        self.assertEqual(result["next"], 3)
        self.assertEqual([m["text"] for m in result["messages"]], ["private message"])
        self.assertEqual(len(result["files"]), 1)
        self.assertEqual(result["status"], "closed")
        calls = notifications.read_text()
        self.assertEqual(len(calls.splitlines()), 3)
        self.assertNotIn("private", calls)
        self.assertNotIn(token, calls)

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

        got = self.cli_json("recv", token, "--wait", "0.2")
        self.assertTrue(got["timeout"])
        self.assertEqual(got["messages"], [])

        timed_out = self.cli("wait", token, "--timeout", "0.2", "--interval", "0.05")
        self.assertEqual(timed_out.returncode, 124)
        self.assertTrue(json.loads(timed_out.stdout)["timeout"])

    def test_local_session_message_is_forwardable_chinese_invitation(self):
        data = self.start_channel(note="请把发票发来")
        message, link = data["message"], data["link"]
        self.assertIsInstance(message, str)
        self.assertEqual(message.count("\n"), 0)
        self.assertIn(link, message)
        self.assertIn("链接", message)
        self.assertIn("请把发票发来", message)
        self.assertTrue(any("\u4e00" <= ch <= "\u9fff" for ch in message))
        self.assertEqual(message.count("http://"), 1)
        self.assertTrue(message.endswith(link))

    def test_session_id_receipt_routing_isolation_and_redaction(self):
        data = self.start_channel(note="收据路由")
        link, token = data["link"], data["token"]
        inbox = self.root / "cache" / "pi-wake" / "inbox"
        session_inbox = inbox / "test-session"

        self.cli_json("recv", token, "--after", "0")
        self.cli_json("status", token)
        self.assertFalse(session_inbox.exists())

        peer_message = "这是私密消息内容-XYZ"
        peer_file = self.root / "秘密文件名-XYZ.txt"
        peer_file.write_text("peer data", encoding="utf-8")
        self.cli_json("send", link, "--sender", "peer", peer_message)
        self.cli_json("upload", link, "--sender", "peer", str(peer_file))
        self.cli_json("recv", token, "--after", "0")

        receipts = sorted(session_inbox.glob("*.json"))
        self.assertEqual(len(receipts), 2)
        payloads = []
        for receipt_file in receipts:
            text = receipt_file.read_text(encoding="utf-8")
            payload = json.loads(text)
            payloads.append(payload)
            for secret in (token, peer_message, peer_file.name, "收据路由"):
                self.assertNotIn(secret, text)
                self.assertNotIn(secret, receipt_file.name)
                self.assertNotIn(secret, str(receipt_file))
            self.assertEqual(payload["source"], "agent-link")
            self.assertEqual(payload["channel"], token[:8])
            self.assertEqual(len(payload["channel"]), 8)
            self.assertIsInstance(payload["time"], int)
            self.assertNotIsInstance(payload["time"], bool)
            self.assertEqual(receipt_file.name, f'{payload["channel"]}-{payload["next"]}.json')
        self.assertEqual(sorted(p["kind"] for p in payloads), ["file", "message"])
        self.assertTrue(all(p["count"] == 1 for p in payloads))

        previous_env = self.env
        self.env = previous_env.copy()
        self.env["AGENT_LINK_SESSION_ID"] = "other-session"
        try:
            other = self.start_channel(note="隔离会话")
            self.cli_json("send", other["link"], "--sender", "peer", "隔离消息")
            # The token allows local inspection from another session, without a receipt.
            self.assertEqual(self.cli_json("recv", token)["messages"][0]["text"], peer_message)
        finally:
            self.env = previous_env
        other_receipts = sorted((inbox / "other-session").glob("*.json"))
        self.assertEqual(len(other_receipts), 1)
        other_payload = json.loads(other_receipts[0].read_text(encoding="utf-8"))
        self.assertEqual(other_payload["kind"], "message")
        self.assertEqual(len(sorted(session_inbox.glob("*.json"))), 2)
        other_text = other_receipts[0].read_text(encoding="utf-8")
        self.assertNotIn(peer_message, other_text)
        self.assertNotIn(peer_file.name, other_text)

    def test_receipt_session_fallback_order_and_explicit_empty(self):
        cache = self.root / "cache"
        base_env = {k: v for k, v in os.environ.items()
                    if k not in ("AGENT_LINK_SESSION_ID", "PI_WAKE_SESSION_ID", "PI_SESSION_ID")}
        base_env["XDG_CACHE_HOME"] = str(cache)
        cases = [
            ({"PI_SESSION_ID": "pi-session"}, "pi-session", "only-pi1"),
            ({"PI_WAKE_SESSION_ID": "wake-session", "PI_SESSION_ID": "pi-session"},
             "wake-session", "wake-wi1"),
            ({"AGENT_LINK_SESSION_ID": "link-session",
              "PI_WAKE_SESSION_ID": "wake-session", "PI_SESSION_ID": "pi-session"},
             "link-session", "link-wi1"),
        ]
        for extra, expected, channel in cases:
            with mock.patch.dict(os.environ, {**base_env, **extra}, clear=True):
                module.queue_receipt(channel + "-secret", "message", 2, 3)
            receipt = cache / "pi-wake" / "inbox" / expected / f"{channel}-3.json"
            payload = json.loads(receipt.read_text(encoding="utf-8"))
            self.assertEqual(payload["source"], "agent-link")
            self.assertEqual(payload["channel"], channel)
            self.assertEqual(payload["kind"], "message")
            self.assertEqual(payload["count"], 2)
            self.assertEqual(payload["next"], 3)

        disabled_envs = [
            {"AGENT_LINK_SESSION_ID": "", "PI_WAKE_SESSION_ID": "wake-session",
             "PI_SESSION_ID": "pi-session"},
            {"PI_WAKE_SESSION_ID": "", "PI_SESSION_ID": "pi-session"},
        ]
        before = set((cache / "pi-wake" / "inbox").rglob("*.json"))
        for extra in disabled_envs:
            with mock.patch.dict(os.environ, {**base_env, **extra}, clear=True):
                module.queue_receipt("disabled-channel", "file", 1, 1)
        self.assertEqual(set((cache / "pi-wake" / "inbox").rglob("*.json")), before)
        self.assertFalse((cache / "agent-link").exists())

    def test_pi_host_rejects_disabled_or_misdirected_receipts(self):
        self.env.update(PI_CODING_AGENT="true", PI_SESSION_ID="current", PI_WAKE_ACTIVE_SESSION="current")
        for override in ("", "other", None):
            if override is None:
                self.env.pop("AGENT_LINK_SESSION_ID")
                self.env["PI_WAKE_SESSION_ID"] = "other"
            else:
                self.env["AGENT_LINK_SESSION_ID"] = override
            result = self.cli_json("receive", "--local", "--detach", expect=1)
            self.assertIn("SESSION_ID", result["error"])
            self.assertNotIn("link", result)

    def test_pi_cannot_resume_with_another_sessions_listener(self):
        data = self.start_channel()
        token = data["token"]
        self.cli_json("stop", token)
        self.env.update(PI_CODING_AGENT="true", PI_SESSION_ID="test-session", PI_WAKE_ACTIVE_SESSION="other")
        denied = self.cli_json("resume", token, expect=1)
        self.assertTrue(denied["needs_pi_wake"])
        self.assertEqual(self.cli_json("status", token)["status"], "stopped")
        self.env["PI_WAKE_ACTIVE_SESSION"] = "test-session"
        self.assertTrue(self.cli_json("resume", token)["active"])

    def test_empty_session_id_disables_receipts(self):
        self.env["AGENT_LINK_SESSION_ID"] = ""
        self.env["PI_WAKE_SESSION_ID"] = "pi-wake-fallback-must-not-be-used"
        self.env["PI_SESSION_ID"] = "pi-fallback-must-not-be-used"
        data = self.start_channel()
        link = data["link"]
        peer_file = self.root / "peer.txt"
        peer_file.write_text("data", encoding="utf-8")
        self.cli_json("send", link, "--sender", "peer", "message")
        self.cli_json("upload", link, "--sender", "peer", str(peer_file))
        inbox = self.root / "cache" / "pi-wake" / "inbox"
        receipts = list(inbox.rglob("*.json")) if inbox.exists() else []
        self.assertEqual(receipts, [])
        self.assertFalse((inbox / "pi-wake-fallback-must-not-be-used").exists())
        self.assertFalse((inbox / "pi-fallback-must-not-be-used").exists())
        self.assertFalse((self.root / "cache" / "agent-link").exists())


if __name__ == "__main__":
    unittest.main()
