"""Real localhost inboxes; no public tunnel, browser, or model required."""

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
from unittest import mock

from test_agent_link import LinkFixture, http_request, module


class PairTests(LinkFixture):
    def setUp(self):
        super().setUp()
        self.a = self.start_channel()
        with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID="bob"):
            self.b = self.start_channel()

    def pair(self, *options):
        return self.cli_json("pair", "Bob", self.a["token"], self.b["link"], *options)

    def test_explicit_round_trip_files_budgets_and_receipts(self):
        self.pair("--turns", "2")
        with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID="bob"):
            self.cli_json("send", "Alice", "no implicit pairing", expect=1)
            self.cli_json("pair", "Alice", self.b["token"], self.a["link"], "--turns", "2")
        self.cli_json("send", "Bob", "What time?")
        with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID="bob"):
            msg, = self.cli_json("recv", "Alice")["messages"]
            self.assertEqual(msg["text"], "What time?")
            self.assertEqual(self.cli_json("send", "Alice", "10:30")["remaining"], 1)
        incoming = self.cli_json("recv", "Bob")
        self.assertEqual([m["text"] for m in incoming["messages"]], ["10:30"])
        source = self.root / "approved.bin"
        source.write_bytes(b"approved")
        self.assertEqual(self.cli_json("upload", "Bob", source)["remaining"], 0)
        with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID="bob"):
            page = self.cli_json("recv", "Alice", "--after", "1")
            self.assertEqual(page["messages"], [])
            self.assertEqual(Path(page["files"][0]["path"]).read_bytes(), b"approved")
            self.cli_json("send", "Alice", "Received")
            self.cli_json("upload", "Alice", source, expect=1)
        self.assertIn("limit", self.cli_json("send", "Bob", "extra", expect=1)["error"])
        self.assertEqual(self.cli_json("recv", "Bob", "--after", "1")["messages"][0]["text"], "Received")
        status = self.cli_json("status", "Bob")
        self.assertTrue(status["incoming"]["active"])
        self.assertEqual(status["incoming"]["incoming_seq"], 2)
        self.assertTrue(status["outgoing"]["reachable"])
        self.assertEqual(status["outgoing"]["last"]["delivery"], "acknowledged")
        self.assertEqual(status["outgoing"]["remaining"], 0)
        self.assertEqual(status["notifications"]["listener"], "unconfirmed")
        self.assertEqual(status["notifications"]["queued"], 2)
        self.assertNotIn(self.b["token"], json.dumps(status))
        inbox = self.root / "cache" / "pi-wake" / "inbox"
        for session, data, kinds in (("test-session", self.a, ["message", "message"]),
                                     ("bob", self.b, ["message", "file"])):
            receipts = [json.loads(p.read_text()) for p in sorted((inbox / session).glob("*.json"))]
            self.assertEqual([r["kind"] for r in receipts], kinds)
            self.assertEqual({r["channel"] for r in receipts}, {data["token"][:8]})

    def test_empty_tokens_and_implicit_selection_cannot_grab_another_inbox(self):
        self.assertEqual(self.cli_json("status")["token"], self.a["token"])
        with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID="unrelated"):
            for command in ("status", "wait", "stop"):
                self.cli_json(command, expect=1, timeout=3)
        for command in ("status", "recv", "stop", "close"):
            self.cli_json(command, "", expect=1)
        self.cli_json("pair", "Bob", "", self.a["link"], expect=1)
        for inbox in self.a, self.b:
            self.assertTrue(self.cli_json("status", inbox["token"])["active"])

    def test_only_the_original_session_can_pair_and_use_the_name(self):
        for alias, local, remote in (("Bob", self.a, self.a), ("Bob", self.b, self.a),
                                     ("../Bob", self.a, self.b), (self.b["token"], self.a, self.b)):
            self.cli_json("pair", alias, local["token"], remote["link"], expect=1)
        for n in ("0", "-1", "101"):
            self.cli_json("pair", "Bob", self.a["token"], self.b["link"], "--turns", n, expect=1)
        self.pair()
        pair, = (self.root / "state" / "pairs").rglob("*.json")
        self.assertEqual(pair.stat().st_mode & 0o777, 0o600)
        self.assertEqual(pair.parent.stat().st_mode & 0o777, 0o700)
        self.assertNotIn(self.b["token"], json.dumps(self.cli_json("status", self.a["token"])))
        for other in ("", "bob", "unrelated"):
            with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID=other):
                self.cli_json("send", "Bob", "wrong session", expect=1)
                self.cli_json("recv", "Bob", expect=1)
                self.cli_json("status", "Bob", expect=1)
        self.cli_json("stop", self.a["token"])
        with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID="bob"):
            self.cli_json("resume", self.a["token"], expect=1)
        self.resume_channel(self.a["token"])
        self.assertEqual(self.cli_json("recv", self.b["token"])["messages"], [])
        self.assertTrue(self.cli_json("status", "Bob")["incoming"]["active"])

    def test_dead_peer_never_retargets_or_closes_the_inbox(self):
        self.pair("--turns", "2")
        self.cli_json("close", self.b["token"])
        self.cli_json("send", "Bob", "unreachable", expect=1)
        status = self.cli_json("status", "Bob")
        self.assertFalse(status["outgoing"]["reachable"])
        self.assertEqual(status["outgoing"]["remaining"], 2)
        self.assertTrue(status["incoming"]["active"])
        self.assertEqual(http_request(self.a["link"] + "/message", "POST", b'{"text":"still open"}')[0], 200)
        self.assertEqual(self.cli_json("recv", "Bob")["messages"][0]["text"], "still open")
        replacement = self.start_channel()
        args = ("pair", "Bob", self.a["token"], replacement["link"])
        self.cli_json(*args, expect=1)
        self.cli_json("send", "Bob", "still unreachable", expect=1)
        self.assertEqual(self.cli_json("recv", replacement["token"])["messages"], [])
        self.assertEqual(self.cli_json(*args, "--replace")["remaining"], 2)
        self.cli_json("send", "Bob", "approved")
        self.cli_json("unpair", "Bob")
        self.cli_json("send", "Bob", "no alias", expect=1)
        self.assertTrue(self.cli_json("status", self.a["token"])["active"])
        self.cli_json("close", self.a["token"])
        self.cli_json("resume", self.a["token"], expect=1)
        self.assertEqual(self.cli_json("recv", self.a["token"])["messages"][0]["text"], "still open")
        page = self.cli_json("recv", replacement["token"])
        self.assertTrue(page["active"])
        self.assertEqual([m["text"] for m in page["messages"]], ["approved"])

    def test_pair_credentials_are_not_included_in_directory_uploads(self):
        self.pair()
        package = self.root / "share"
        package.mkdir()
        (package / "text").write_bytes(b"ok")
        secret, = (self.root / "state" / "pairs").rglob("*.json")
        (package / "not-approved").symlink_to(secret)
        self.cli_json("upload", "Bob", secret, expect=1)
        self.cli_json("upload", "Bob", package)
        files = self.cli_json("recv", self.b["token"])["files"]
        self.assertEqual([entry["name"] for entry in files], ["text"])

    def test_competing_sends_cannot_overspend(self):
        self.pair("--turns", "1")
        gate = threading.Barrier(4)

        def run(i):
            gate.wait(timeout=5)
            return self.cli("send", "Bob", str(i)).returncode

        with ThreadPoolExecutor(max_workers=4) as pool:
            self.assertEqual(sorted(pool.map(run, range(4))), [0, 1, 1, 1])
        self.assertEqual(len(self.cli_json("recv", self.b["token"])["messages"]), 1)
        self.assertEqual(self.cli_json("status", "Bob")["outgoing"]["remaining"], 0)

    def test_crash_after_real_deposit_preserves_unknown_and_spent_turn(self):
        self.pair("--turns", "2")
        crash = """import os
from test_agent_link import module
post = module.http_json
def lose_ack(url, **kwargs):
    result = post(url, **kwargs)
    if url.endswith("/message") and result[0] == 200:
        os._exit(91)
    return result
module.http_json = lose_ack
module.main(["send", "Bob", "once"])
"""
        proc = subprocess.run([sys.executable, "-c", crash], cwd=Path(__file__).parent,
                              env=self.env, timeout=15)
        self.assertEqual(proc.returncode, 91)
        out = self.cli_json("status", "Bob")["outgoing"]
        self.assertEqual((out["last"]["delivery"], out["remaining"]), ("unknown", 1))
        # Address verification or re-pairing cannot imply an acknowledgement.
        self.pair("--replace")
        for _ in range(2):
            self.assertIn("unknown", self.cli_json("send", "Bob", "once", expect=1)["error"])
        self.assertEqual(len(self.cli_json("recv", self.b["token"])["messages"]), 1)
        self.cli_json("send", "Bob", "confirmed next", "--ack-unknown")
        seen = self.cli_json("recv", self.b["token"])["messages"]
        self.assertEqual([m["text"] for m in seen], ["once", "confirmed next"])


class PeerURLTests(LinkFixture):
    def test_no_write_to_legacy_changed_or_invalid_peer(self):
        url = "https://test.trycloudflare.com/" + "A" * 24
        for link in ("file:///tmp/test", url + "?redirect=1", url + "#more",
                     url.replace("https:", "http:"), url.replace("test.", "guest@test.")):
            with mock.patch.object(module, "http_json") as request:
                with self.assertRaises(ValueError):
                    module.check_peer(link)
                request.assert_not_called()
        for response in ({"service": "agent-link", "link": url},
                         {"service": "agent-link", "link": url + "A", "deposit_only": True}):
            with mock.patch.object(module, "http_json", return_value=(200, response)) as request:
                with self.assertRaises(ValueError):
                    module.check_peer(url)
                request.assert_called_once_with(url + "?format=json", timeout=5)
