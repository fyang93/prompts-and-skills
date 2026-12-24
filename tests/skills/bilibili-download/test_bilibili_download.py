import importlib.machinery
import importlib.util
import io
import json
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stderr, redirect_stdout
from http.client import IncompleteRead
from pathlib import Path
from threading import Barrier
from unittest.mock import Mock, patch
from urllib.error import HTTPError

script = Path(__file__).resolve().parents[3] / "skills/bilibili-download/scripts/bilibili-download"
loader = importlib.machinery.SourceFileLoader("bilibili_download", str(script))
spec = importlib.util.spec_from_loader(loader.name, loader)
module = importlib.util.module_from_spec(spec)
loader.exec_module(module)


class IdentifyVideoTests(unittest.TestCase):
    def test_identifies_bv_from_url(self):
        self.assertEqual(
            module.identify_video("https://www.bilibili.com/video/BV1Rkuw69EdC/?p=2"),
            ("bvid", "BV1Rkuw69EdC"),
        )

    def test_identifies_av_input(self):
        for value in ("av12345", "12345", "https://m.bilibili.com/video/AV12345?p=2"):
            with self.subTest(value=value):
                self.assertEqual(module.identify_video(value), ("aid", "12345"))

    def test_rejects_unrelated_links(self):
        for value in (
            "https://space.bilibili.com/12345",
            "https://example.com/12345",
            "https://www.bilibili.com/read/12345",
            "https://bilibili.com.example.com/video/av12345",
            "https://example.com/video/BV1Rkuw69EdC",
        ):
            with self.subTest(value=value), self.assertRaises(module.DownloadError):
                module.identify_video(value)


class FilenameTests(unittest.TestCase):
    def test_sanitizes_unsafe_characters(self):
        self.assertEqual(module.safe_filename('a/b:c*?"<>|', "fallback"), "a_b_c______")

    def test_uses_fallback_for_empty_title(self):
        self.assertEqual(module.safe_filename(" .. ", "BV1test"), "BV1test")


class MediaUrlTests(unittest.TestCase):
    def test_collects_primary_and_backup_urls(self):
        playurl = {
            "durl": [
                {
                    "url": "https://cdn.example/primary.mp4",
                    "backup_url": ["https://cdn.example/backup.mp4"],
                }
            ]
        }
        self.assertEqual(
            module.media_urls(playurl),
            ["https://cdn.example/primary.mp4", "https://cdn.example/backup.mp4"],
        )


class Response(io.BytesIO):
    def __init__(self, data=b"abcd", content_range="bytes 0-3/4", status=206):
        super().__init__(data)
        self.status = status
        self.headers = {"Content-Range": content_range}


class DownloadTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)
        self.output = self.directory / "video.mp4"
        self.urls = ["https://cdn.example/primary", "https://cdn.example/backup"]
        self.entry = {"url": self.urls[0], "backup_url": self.urls[1:], "size": 4}
        self.pages = [{"cid": 1, "part": "第一集"}, {"cid": 2, "part": "第二集"}]
        self.play = {"durl": [self.entry]}
        network = patch.object(module, "urlopen", side_effect=self.respond)
        self.urlopen = network.start()
        self.addCleanup(network.stop)
        sleep = patch.object(module.time, "sleep")
        sleep.start()
        self.addCleanup(sleep.stop)

    def respond(self, request, timeout):
        if request.host == "api.bilibili.com":
            data = self.pages if "/pagelist?" in request.full_url else self.play
            return Response(json.dumps({"code": 0, "data": data}).encode(), status=200)
        return Response()

    def cli(self, *args, ok=False):
        stdout, stderr = io.StringIO(), io.StringIO()
        argv = [str(script), "--json", "--output-dir", str(self.directory), *args]
        with patch.object(sys, "argv", argv), redirect_stdout(stdout), redirect_stderr(stderr):
            self.assertEqual(module.main(), 0 if ok else 1)
        self.assertEqual(stderr.getvalue(), "")
        self.assertEqual(len(stdout.getvalue().splitlines()), 1)
        result = json.loads(stdout.getvalue())
        self.assertIs(result["ok"], ok)
        if not ok:
            self.assertTrue(result["error"])
        return result

    def download(self, urls=None, size=4):
        module.download_parallel(urls or self.urls, self.output, size, "referer", None, 2, 4, False)

    def test_av_referer_page_and_long_generated_filename(self):
        title = "分集" * 60
        self.pages[1]["part"] = title
        result = self.cli("av12345?p=1", "--page", "2", ok=True)
        self.assertEqual((result["cid"], result["title"], result["bytes"]), (2, title, 4))
        output = Path(result["output"])
        self.assertTrue(output.name.startswith("12345_02_分集"))
        self.assertTrue(output.name.endswith(".mp4"))
        self.assertLessEqual(len(output.name.encode()), 255)
        self.assertEqual(output.read_bytes(), b"abcd")
        for call in self.urlopen.call_args_list:
            self.assertEqual(call.args[0].get_header("Referer"), "https://www.bilibili.com/video/av12345/")

    def test_disconnect_during_read_retries_on_backup(self):
        for error in (ConnectionResetError(), IncompleteRead(b"a", 3)):
            response = Response()
            response.read = Mock(side_effect=error)
            self.urlopen.reset_mock()
            self.urlopen.side_effect = [response, Response()]
            self.download()
            self.assertEqual([c.args[0].full_url for c in self.urlopen.call_args_list], self.urls)
            self.assertEqual(self.output.read_bytes(), b"abcd")
            self.output.unlink()

    def test_rejects_wrong_total_unknown_total_and_short_body(self):
        for body, header in ((b"abcd", "bytes 0-3/8"), (b"abcd", "bytes 0-3/*"), (b"abc", "bytes 0-3/4")):
            with self.subTest(header=header):
                self.urlopen.side_effect = lambda *a, **kw: Response(body, header)
                with self.assertRaises(module.DownloadError):
                    self.download()
                self.assertEqual(list(self.directory.iterdir()), [])

    def test_json_errors_hide_transport_details_and_clean_up(self):
        for error in (ConnectionResetError("private"), HTTPError(self.urls[0], 403, "private", {}, None)):
            with self.subTest(error=error):
                def fail_media(request, timeout):
                    if request.host == "cdn.example":
                        raise error
                    return self.respond(request, timeout)

                self.urlopen.side_effect = fail_media
                result = self.cli("av12345")
                self.assertNotIn("private", result["error"])
                if isinstance(error, HTTPError):
                    self.assertIn("403", result["error"])
                self.assertEqual(list(self.directory.iterdir()), [])

    def test_api_and_probe_retry_interruptions(self):
        pages = Response(json.dumps({"code": 0, "data": self.pages}).encode())
        play = Response(json.dumps({"code": 0, "data": {"durl": [{"url": self.urls[0]}]}}).encode())
        self.urlopen.side_effect = [
            ConnectionResetError(), pages, play,
            IncompleteRead(b""), Response(b"a", "bytes 0-0/4"), Response(),
        ]
        result = self.cli("https://www.bilibili.com/video/BV1Rkuw69EdC/?p=2", ok=True)
        self.assertEqual((result["page"], result["bytes"]), (2, 4))
        self.assertEqual(self.urlopen.call_args_list[4].args[0].get_header("Range"), "bytes=0-0")

    def test_api_denial_stops_before_media(self):
        self.urlopen.side_effect = [Response(json.dumps({"code": -101, "message": "请登录"}).encode())]
        self.assertIn("请登录", self.cli("av12345")["error"])
        self.assertEqual(self.urlopen.call_count, 1)

    def test_denial_stops_queued_chunks(self):
        self.urlopen.side_effect = HTTPError(self.urls[0], 403, "denied", {}, None)
        with self.assertRaisesRegex(module.DownloadError, "403"):
            self.download([self.urls[0]], size=400)
        self.assertLessEqual(self.urlopen.call_count, 2)

    @unittest.skipIf(module.os.name == "nt", "Windows uses rename")
    def test_no_hardlinks_fails_before_media_transfer(self):
        with patch.object(module.os, "link", side_effect=PermissionError()):
            self.assertIn("硬链接", self.cli("av12345")["error"])
        self.assertEqual(self.urlopen.call_count, 2)
        self.assertEqual(list(self.directory.iterdir()), [])

    def test_write_failure_is_not_retried_or_published(self):
        self.output.write_bytes(b"original")
        with patch.object(Path, "open", side_effect=PermissionError("denied")):
            self.cli("12345", "--output", str(self.output), "--force")
        self.assertEqual(self.urlopen.call_count, 3)
        self.assertEqual(self.output.read_bytes(), b"original")
        self.assertEqual(list(self.directory.iterdir()), [self.output])

    def test_json_filesystem_bad_api_and_argument_errors(self):
        with patch.object(Path, "mkdir", side_effect=PermissionError("denied")):
            self.cli("av12345")
        self.output.mkdir()
        self.cli("av12345", "--output", str(self.output), "--force")
        self.assertEqual(list(self.directory.iterdir()), [self.output])
        self.entry["size"] = "bad size"
        self.cli("av12345")
        self.cli("av12345", "--workers", "bad")

    def test_rejects_unsupported_streams_without_media_requests(self):
        for self.play in ({"dash": {"video": [{}]}}, {"durl": [self.entry, self.entry]}):
            self.urlopen.reset_mock()
            self.assertIn("ffmpeg", self.cli("av12345")["error"])
            self.assertEqual(self.urlopen.call_count, 2)

    def test_late_destination_is_preserved_unless_forced(self):
        def create_destination(*args, **kwargs):
            self.output.write_bytes(b"other")
            return Response()

        self.urlopen.side_effect = create_destination
        with self.assertRaises(module.DownloadError):
            self.download()
        self.assertEqual(self.output.read_bytes(), b"other")
        self.urlopen.side_effect = self.respond
        self.cli("12345", "--output", str(self.output), "--force", ok=True)
        self.assertEqual(self.output.read_bytes(), b"abcd")
        self.assertEqual(list(self.directory.iterdir()), [self.output])

    def test_concurrent_writers_publish_only_one_complete_file(self):
        barrier = Barrier(4, timeout=5)

        def concurrent_read(request, timeout):
            barrier.wait()
            start = int(request.get_header("Range").split("=")[1].split("-")[0])
            data = b"a" if request.full_url == self.urls[0] else b"b"
            return Response(data * 4, f"bytes {start}-{start + 3}/8")

        self.urlopen.side_effect = concurrent_read
        with ThreadPoolExecutor(max_workers=2) as pool:
            writers = [pool.submit(self.download, [url], 8) for url in self.urls]
        outcomes = [writer.exception() for writer in writers]
        self.assertEqual(outcomes.count(None), 1)
        self.assertIsInstance(next(e for e in outcomes if e), module.DownloadError)
        winner = b"a" if outcomes[0] is None else b"b"
        self.assertEqual(self.output.read_bytes(), winner * 8)
        self.assertEqual(list(self.directory.iterdir()), [self.output])

    def test_cookie_only_sent_to_bilibili_api(self):
        self.cli("12345", "--cookie", "SESSDATA=secret", ok=True)
        for call in self.urlopen.call_args_list:
            request = call.args[0]
            if request.host == "api.bilibili.com":
                self.assertEqual(request.get_header("Cookie"), "SESSDATA=secret")
                # Must be unredirected so urllib drops Cookie on redirects.
                self.assertNotIn("Cookie", request.headers)
                self.assertEqual(request.unredirected_hdrs.get("Cookie"), "SESSDATA=secret")
            else:
                self.assertIsNone(request.get_header("Cookie"))


if __name__ == "__main__":
    unittest.main()
