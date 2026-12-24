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


# Synthetic ISO BMFF boxes, no encoded media.
MP4 = (
    b"\0\0\0\x14ftypisom\0\0\0\0mp42"
    b"\0\0\0\x10moov\0\0\0\x08trak"
    b"\0\0\0\x0cmdatabcd"
)
RANGE = f"bytes 0-{len(MP4) - 1}/{len(MP4)}"


class Response(io.BytesIO):
    def __init__(self, data=MP4, content_range=RANGE, status=206):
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
        self.entry = {"url": self.urls[0], "backup_url": self.urls[1:], "size": len(MP4)}
        self.media = MP4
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
        return Response(self.media)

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

    def download(self, urls=None, size=len(MP4), chunk_size=len(MP4)):
        module.download_parallel(urls or self.urls, self.output, size, "referer", None, 2, chunk_size, False)

    def test_invalid_page_never_defaults_to_first_but_explicit_page_wins(self):
        for query in ("p=no", "p=", "p", "p=0", "p=-1", "p=1&p=2", "p=1.5"):
            with self.subTest(query=query):
                self.assertIn("分 P", self.cli("av12345?" + query)["error"])
                self.assertEqual(list(self.directory.iterdir()), [])
        self.urlopen.assert_not_called()
        result = self.cli("av12345?p=no", "--page", "2", ok=True)
        self.assertEqual((result["page"], result["cid"]), (2, 2))

    def test_single_flv_is_rejected_before_media_request(self):
        self.play["format"] = "flv"
        self.assertIn("MP4", self.cli("av12345")["error"])
        self.assertEqual(self.urlopen.call_count, 2)
        self.assertEqual(list(self.directory.iterdir()), [])

    def test_same_size_wrong_container_is_never_published(self):
        self.play["format"] = "mp4_720"
        self.output.write_bytes(b"original")
        for self.media in (
            b"FLV".ljust(len(MP4)), b"<html>".ljust(len(MP4)), MP4[:20] + bytes(len(MP4) - 20),
            MP4.replace(b"isom", b"qt  "), MP4.replace(b"\x0cmdat", b"\xffmdat"),
        ):
            with self.subTest(media=self.media):
                self.assertIn("MP4", self.cli("av12345", "--output", str(self.output), "--force")["error"])
                self.assertEqual(self.output.read_bytes(), b"original")
                self.assertEqual(list(self.directory.iterdir()), [self.output])
        self.media = MP4
        self.cli("av12345", "--output", str(self.output), "--force", ok=True)
        self.assertEqual(self.output.read_bytes(), MP4)

    def test_av_referer_page_and_long_generated_filename(self):
        title = "分集" * 60
        self.pages[1]["part"] = title
        result = self.cli("av12345?p=1", "--page", "2", ok=True)
        self.assertEqual((result["cid"], result["title"], result["bytes"]), (2, title, len(MP4)))
        output = Path(result["output"])
        self.assertTrue(output.name.startswith("12345_02_分集"))
        self.assertTrue(output.name.endswith(".mp4"))
        self.assertLessEqual(len(output.name.encode()), 255)
        self.assertEqual(output.read_bytes(), MP4)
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
            self.assertEqual(self.output.read_bytes(), MP4)
            self.output.unlink()

    def test_rejects_wrong_total_unknown_total_and_short_body(self):
        for body, header in ((MP4, RANGE + "0"), (MP4, RANGE.split("/")[0] + "/*"), (MP4[:-1], RANGE)):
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
            IncompleteRead(b""), Response(b"a", f"bytes 0-0/{len(MP4)}"), Response(),
        ]
        result = self.cli("https://www.bilibili.com/video/BV1Rkuw69EdC/?p=2", ok=True)
        self.assertEqual((result["page"], result["bytes"]), (2, len(MP4)))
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
        self.assertEqual(self.output.read_bytes(), MP4)
        self.assertEqual(list(self.directory.iterdir()), [self.output])

    def test_concurrent_writers_publish_only_one_complete_file(self):
        barrier = Barrier(4, timeout=5)
        chunk_size = len(MP4) // 2
        streams = {self.urls[0]: MP4, self.urls[1]: MP4.replace(b"isom", b"mp42").replace(b"abcd", b"efgh")}

        def concurrent_read(request, timeout):
            barrier.wait()
            start = int(request.get_header("Range").split("=")[1].split("-")[0])
            end = start + chunk_size
            return Response(streams[request.full_url][start:end], f"bytes {start}-{end - 1}/{len(MP4)}")

        self.urlopen.side_effect = concurrent_read
        with ThreadPoolExecutor(max_workers=2) as pool:
            writers = [pool.submit(self.download, [url], len(MP4), chunk_size) for url in self.urls]
        outcomes = [writer.exception() for writer in writers]
        self.assertEqual(outcomes.count(None), 1)
        self.assertIsInstance(next(e for e in outcomes if e), module.DownloadError)
        winner = self.urls[outcomes.index(None)]
        self.assertEqual(self.output.read_bytes(), streams[winner])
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
