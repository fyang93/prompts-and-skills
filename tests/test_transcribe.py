import contextlib
import json
import importlib.machinery
import importlib.util
import io
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path
from unittest.mock import patch

script = Path(__file__).resolve().parents[1] / "skills/transcribe/scripts/transcribe"
loader = importlib.machinery.SourceFileLoader("transcribe", str(script))
spec = importlib.util.spec_from_loader(loader.name, loader)
module = importlib.util.module_from_spec(spec)
loader.exec_module(module)


class OverlapTests(unittest.TestCase):
    def test_removes_repeated_boundary_despite_punctuation(self):
        previous = "我们先把鸡肉放进锅里，然后加入葱姜蒜。"
        current = "然后加入葱姜蒜，再翻炒两分钟。"
        self.assertEqual(module.trim_overlap(previous, current), "再翻炒两分钟。")

    def test_keeps_unmatched_text(self):
        self.assertEqual(module.trim_overlap("油热之后放入鸡肉。", "准备适量的辣椒。"), "准备适量的辣椒。")

    def test_minor_recognition_difference(self):
        self.assertEqual(module.trim_overlap("然后把鸡肉炒到金黄色。", "然后把鸡肉炒到金黄色，再加入酱油。"), "再加入酱油。")


class FfmpegTests(unittest.TestCase):
    def test_extract_pcm_reaps_mock_ffmpeg(self):
        with tempfile.TemporaryDirectory() as directory:
            ffmpeg = Path(directory) / "ffmpeg"
            ffmpeg.write_text("#!/usr/bin/env python3\nimport sys\nsys.stdout.buffer.write(b'pcm')\n", encoding="utf-8")
            ffmpeg.chmod(0o755)
            video = Path(directory) / "video.mp4"
            video.write_bytes(b"not used")
            self.assertEqual(module.extract_pcm(video, str(ffmpeg), timeout=2), b"pcm")


class ProgressTests(unittest.TestCase):
    def test_progress_uses_stdout(self):
        stdout = io.StringIO()
        stderr = io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            module.report_progress("识别第 1/2 段...")
        self.assertEqual(stdout.getvalue(), "识别第 1/2 段...\n")
        self.assertEqual(stderr.getvalue(), "")


class ProviderProcessTests(unittest.TestCase):
    def write_provider(self, directory: str, source: str) -> Path:
        path = Path(directory) / "provider.py"
        path.write_text(textwrap.dedent(source), encoding="utf-8")
        return path

    def test_provider_stderr_is_drained_while_segment_runs(self):
        with tempfile.TemporaryDirectory() as directory:
            provider = self.write_provider(
                directory,
                """
                import json
                import sys

                print(json.dumps({"type": "session_started"}), flush=True)
                for line in sys.stdin:
                    sys.stderr.write("x" * 200000 + "\\n")
                    sys.stderr.flush()
                    if json.loads(line).get("type") == "finish":
                        print(json.dumps({"type": "final", "text": "测试文本"}), flush=True)
                        break
                """,
            )
            result = module.transcribe_segment(
                b"\\0" * module.PCM_BYTES_PER_SECOND,
                provider,
                None,
                finish_grace=1,
                session_timeout=2,
                pace_factor=1,
                completion_timeout=3,
            )
        self.assertEqual(result, "测试文本")

    def test_main_writes_transcript_file_and_progress(self):
        with tempfile.TemporaryDirectory() as directory:
            provider = self.write_provider(
                directory,
                """
                import json
                import sys

                print(json.dumps({"type": "session_started"}), flush=True)
                for line in sys.stdin:
                    if json.loads(line).get("type") == "finish":
                        print(json.dumps({"type": "final", "text": "测试文本"}), flush=True)
                        break
                """,
            )
            video = Path(directory) / "video.mp4"
            output = Path(directory) / "video.txt"
            video.write_bytes(b"not used")
            stdout = io.StringIO()
            stderr = io.StringIO()
            argv = [
                str(script),
                str(video),
                "--output",
                str(output),
                "--segment-seconds",
                "10",
                "--jitter-seconds",
                "0",
                "--overlap-seconds",
                "0",
                "--pace-factor",
                "1",
                "--retries",
                "0",
            ]
            with (
                patch.object(module, "provider_path", return_value=provider),
                patch.object(module, "resolve_ffmpeg", return_value="mock-ffmpeg"),
                patch.object(module, "resolve_libopus", return_value="mock-libopus"),
                patch.object(module, "extract_pcm", return_value=b"\\0" * module.PCM_BYTES_PER_SECOND),
                patch.object(sys, "argv", argv),
                contextlib.redirect_stdout(stdout),
                contextlib.redirect_stderr(stderr),
            ):
                result = module.main()
            transcript = output.read_text(encoding="utf-8")
        self.assertEqual(result, 0)
        lines = stdout.getvalue().splitlines()
        self.assertGreater(len(lines), 1)
        self.assertTrue(any(line.startswith("识别第 1/1 段") for line in lines))
        self.assertIn(f"完成: {output}", lines)
        self.assertEqual(transcript, "测试文本\n")
        self.assertEqual(stderr.getvalue(), "")

    def test_audio_feed_has_a_deadline(self):
        with tempfile.TemporaryDirectory() as directory:
            provider = self.write_provider(
                directory,
                """
                import json
                import sys
                import time

                print(json.dumps({"type": "session_started"}), flush=True)
                time.sleep(10)
                """,
            )
            with self.assertRaisesRegex( module.TranscriptionError, "发送音频到 Doubao 超时"):
                module.transcribe_segment(
                    b"\\0" * module.PCM_BYTES_PER_SECOND,
                    provider,
                    None,
                    finish_grace=1,
                    session_timeout=2,
                    pace_factor=1,
                    feed_timeout=0.2,
                    completion_timeout=1,
                )


class RetryTests(unittest.TestCase):
    def test_exponential_backoff_is_bounded(self):
        self.assertEqual([module.retry_delay(i) for i in range(7)], [30, 60, 120, 240, 300, 300, 300])


class CheckpointTests(unittest.TestCase):
    def invoke_main(self, directory, output, side_effect, extra=()):
        provider = Path(directory) / "provider.py"
        provider.write_text("# offline mock provider\\n", encoding="utf-8")
        video = Path(directory) / "video.mp4"
        if not video.exists():
            video.write_bytes(b"stable source")
        stdout = io.StringIO()
        stderr = io.StringIO()
        argv = [
            str(script),
            str(video),
            "--output",
            str(output),
            "--segment-seconds",
            "10",
            "--jitter-seconds",
            "0",
            "--overlap-seconds",
            "2",
            "--pace-factor",
            "1",
            "--retries",
            "0",
            *extra,
        ]
        with (
            patch.object(module, "provider_path", return_value=provider),
            patch.object(module, "resolve_ffmpeg", return_value="mock-ffmpeg"),
            patch.object(module, "resolve_libopus", return_value="mock-libopus"),
            patch.object(module, "extract_pcm", return_value=b"\0" * (24 * module.PCM_BYTES_PER_SECOND)),
            patch.object(module, "transcribe_segment", side_effect=side_effect) as transcribe,
            patch.object(module.time, "sleep", return_value=None),
            patch.object(sys, "argv", argv),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = module.main()
        return result, stdout.getvalue(), stderr.getvalue(), transcribe.call_count

    def test_resume_skips_completed_segments_and_preserves_overlap_plan(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            first_result = self.invoke_main(
                directory,
                output,
                ["我们先把葱姜蒜加入锅中，然后加入葱姜蒜", module.TranscriptionError("第 2 段失败")],
            )
            checkpoint = Path(str(output) + ".checkpoint.json")
            self.assertEqual(first_result[0], 1)
            self.assertEqual(json.loads(checkpoint.read_text())["completed_segments"], 1)
            with patch.object(module, "plan_segments", side_effect=AssertionError("resume must use saved plan")):
                second_result = self.invoke_main(
                    directory,
                    output,
                    ["然后加入葱姜蒜，再翻炒两分钟", "再翻炒两分钟，最后出锅"],
                )
            self.assertEqual(second_result[0], 0)
            self.assertEqual(second_result[3], 2)
            self.assertEqual(
                output.read_text(encoding="utf-8"),
                "我们先把葱姜蒜加入锅中，然后加入葱姜蒜\n\n再翻炒两分钟\n\n最后出锅\n",
            )
            self.assertIn("发现 checkpoint", second_result[1])
            self.assertFalse(Path(str(output) + ".part").exists())

    def test_source_or_config_change_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            self.invoke_main(directory, output, ["首段", module.TranscriptionError("stop")])
            result, _stdout, stderr, calls = self.invoke_main(
                directory, output, [], extra=("--overlap-seconds", "1")
            )
            self.assertEqual(result, 1)
            self.assertEqual(calls, 0)
            self.assertIn("checkpoint 配置不匹配", stderr)

            video = Path(directory) / "video.mp4"
            video.write_bytes(b"changed source")
            result, _stdout, stderr, calls = self.invoke_main(directory, output, [])
            self.assertEqual(result, 1)
            self.assertEqual(calls, 0)
            self.assertIn("checkpoint 源文件标识不匹配", stderr)

    def test_retry_exhaustion_keeps_checkpoint_without_sleeping(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            result, stdout, _stderr, calls = self.invoke_main(
                directory,
                output,
                [module.TranscriptionError("temporary")] * 3,
                extra=("--retries", "2"),
            )
            checkpoint = Path(str(output) + ".checkpoint.json")
            self.assertEqual(result, 1)
            self.assertEqual(calls, 3)
            self.assertEqual(json.loads(checkpoint.read_text())["completed_segments"], 0)
            self.assertIn("等待 30 秒", stdout)
            self.assertIn("等待 60 秒", stdout)
            self.assertIn("已耗尽 2 次重试", stdout)
            self.assertFalse(output.exists())

    def test_interrupt_keeps_completed_checkpoint(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            result, stdout, _stderr, calls = self.invoke_main(
                directory,
                output,
                ["首段", KeyboardInterrupt()],
            )
            checkpoint = Path(str(output) + ".checkpoint.json")
            self.assertEqual(result, 130)
            self.assertEqual(calls, 2)
            self.assertEqual(json.loads(checkpoint.read_text())["completed_segments"], 1)
            self.assertIn("checkpoint 保留", stdout)
            self.assertFalse(output.exists())


class SegmentPlanTests(unittest.TestCase):
    def test_jittered_segments_cover_input_with_overlap(self):
        unit = module.PCM_BYTES_PER_SECOND
        plan = module.plan_segments(200 * unit, 60, 5, 5)
        self.assertEqual(plan[0][0], 0)
        self.assertEqual(plan[-1][1], 200 * unit)
        for start, end in plan[:-1]:
            self.assertTrue(55 * unit <= end - start <= 65 * unit)
        for previous, current in zip(plan, plan[1:]):
            self.assertEqual(previous[1] - current[0], 5 * unit)

    def test_zero_jitter_is_deterministic(self):
        unit = module.PCM_BYTES_PER_SECOND
        self.assertEqual(module.plan_segments(120 * unit, 60, 5, 0), [(0, 60 * unit), (55 * unit, 115 * unit), (110 * unit, 120 * unit)])


if __name__ == "__main__":
    unittest.main()
