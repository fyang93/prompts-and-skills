import importlib.machinery
import importlib.util
import unittest
from pathlib import Path

script = Path(__file__).resolve().parents[1] / "skills/bilibili-download/scripts/bilibili-download"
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
        self.assertEqual(module.identify_video("av12345"), ("aid", "12345"))

    def test_rejects_unrecognized_input(self):
        with self.assertRaises(module.DownloadError):
            module.identify_video("https://example.com/not-a-video")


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


if __name__ == "__main__":
    unittest.main()
