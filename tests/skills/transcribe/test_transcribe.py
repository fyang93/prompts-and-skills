import contextlib
import json
import importlib.machinery
import importlib.util
import io
import shutil
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path
from unittest.mock import patch

script = Path(__file__).resolve().parents[3] / "skills/transcribe/scripts/transcribe"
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
    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "requires local ffmpeg and ffprobe")
    def test_incomplete_audio_is_rejected_even_on_successful_decode(self):
        with tempfile.TemporaryDirectory() as directory:
            for ext, options in (("m4a", ["-c:a", "aac", "-movflags", "+faststart"]), ("mkv", ["-c:a", "pcm_s16le"])):
                with self.subTest(ext=ext):
                    media = Path(directory) / f"silence.{ext}"
                    subprocess.run(
                        ["ffmpeg", "-v", "error", "-f", "s16le", "-ar", "16000", "-ac", "1", "-i", "pipe:0", *options, media],
                        input=bytes(120 * module.PCM_BYTES_PER_SECOND), check=True, timeout=10,
                    )
                    pcm = module.extract_pcm(media, "ffmpeg")
                    self.assertAlmostEqual(len(pcm) / module.PCM_BYTES_PER_SECOND, 120, delta=0.1)
                    data = bytearray(media.read_bytes())
                    if ext == "m4a":
                        # Keep the faststart index intact; cut only the media payload in half.
                        del data[(data.index(b"mdat") + 4 + len(data)) // 2:]
                    else:
                        third = len(data) // 3
                        data[third:2 * third] = bytes(third)
                    media.write_bytes(data)
                    with self.assertRaises(module.TranscriptionError):
                        module.extract_pcm(media, "ffmpeg")

    def test_duration_check_does_not_depend_on_decode_errors(self):
        pcm = bytes(module.PCM_BYTES_PER_SECOND)
        with patch.object(module.subprocess, "Popen") as ffmpeg, patch.object(module.subprocess, "run") as probe:
            ffmpeg.return_value.returncode = 0
            ffmpeg.return_value.communicate.return_value = pcm, b""
            probe.return_value.stdout = b'{"streams":[{"duration":"10"}]}'
            with self.assertRaisesRegex(module.TranscriptionError, "1.00.*10.00"):
                module.extract_pcm(Path("media"), "ffmpeg")
            # A longer video is not evidence of missing audio.
            probe.return_value.stdout = b'{"streams":[{"duration":"1.02"}],"format":{"duration":"10"}}'
            ffmpeg.return_value.communicate.return_value = pcm, b"[warning] Guessed Channel Layout: mono"
            self.assertEqual(module.extract_pcm(Path("media"), "ffmpeg"), pcm)

    def test_premature_eof_is_rejected_without_duration(self):
        with patch.object(module.subprocess, "Popen") as ffmpeg, patch.object(module, "probe_audio_duration", return_value=None):
            ffmpeg.return_value.returncode = 0
            ffmpeg.return_value.communicate.return_value = b"pcm", b"[warning] File ended prematurely"
            with self.assertRaisesRegex(module.TranscriptionError, "截断"):
                module.extract_pcm(Path("media"), "ffmpeg")

    def test_extract_pcm_reaps_mock_ffmpeg(self):
        with tempfile.TemporaryDirectory() as directory:
            ffmpeg = Path(directory) / "ffmpeg"
            ffmpeg.write_text("#!/usr/bin/env python3\nimport sys\nsys.stdout.buffer.write(b'pcm')\n", encoding="utf-8")
            ffmpeg.chmod(0o755)
            video = Path(directory) / "video.mp4"
            video.write_bytes(b"not used")
            stdout = io.StringIO()
            with patch.object(module.subprocess, "run", side_effect=FileNotFoundError()), contextlib.redirect_stdout(stdout):
                self.assertEqual(module.extract_pcm(video, str(ffmpeg), timeout=2), b"pcm")
            self.assertIn("无法确认", stdout.getvalue())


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

    def test_clean_exit_before_audio_finishes_is_not_a_completed_segment(self):
        with tempfile.TemporaryDirectory() as directory:
            provider = self.write_provider(directory, """
                import sys
                print('{"type":"session_started"}', flush=True)
                sys.stdin.readline()
                print('{"type":"final","text":"partial"}', flush=True)
            """)
            with self.assertRaises(module.TranscriptionError):
                module.transcribe_segment(
                    b"x" * module.PCM_BYTES_PER_SECOND * 2, provider, None, 1, 2, 1, completion_timeout=2
                )

    def test_provider_error_after_finish_overrides_final_even_on_exit_zero(self):
        with tempfile.TemporaryDirectory() as directory:
            provider = self.write_provider(
                directory,
                """
                import json, sys
                print('{"type":"session_started"}', flush=True)
                for line in sys.stdin:
                    if json.loads(line)["type"] == "finish":
                        print('{"type":"final","text":"partial"}')
                        print('{"type":"error","code":429,"message":"rate limit"}')
                        break
                """,
            )
            with self.assertRaisesRegex(module.TranscriptionError, "429.*rate limit"):
                module.transcribe_segment(b"pcm", provider, None, 1, 2, 1, completion_timeout=2)

    def test_provider_error_interrupts_live_stream_without_waiting_for_exit(self):
        with tempfile.TemporaryDirectory() as directory:
            provider = self.write_provider(
                directory,
                """
                import sys, time
                print('{"type":"session_started"}', flush=True)
                sys.stdin.readline()
                print('{"type":"error","message":"HTTP 403"}', flush=True)
                time.sleep(10)
                """,
            )
            with self.assertRaisesRegex(module.TranscriptionError, "HTTP 403"):
                module.transcribe_segment(
                    b"\0" * (3 * module.PCM_BYTES_PER_SECOND), provider, None, 1, 2, 1, feed_timeout=1
                )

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
                patch.object(module, "DEFAULT_PROVIDER_PATH", provider),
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
    def test_force_is_not_an_overwrite_option(self):
        with patch.object(sys, "argv", [str(script), "video.mp4", "--force"]), contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as error:
                module.parse_args()
        self.assertEqual(error.exception.code, 2)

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
            "--ffmpeg",
            sys.executable,
            *extra,
        ]
        with (
            patch.object(module, "DEFAULT_PROVIDER_PATH", provider),
            patch.object(module, "provider_path", return_value=provider),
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

    def test_busy_provider_refuses_a_second_job_without_changing_files(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            with patch.object(module, "DEFAULT_PROVIDER_PATH", Path(directory) / "provider.py"):
                with module.acquire_provider_lock():
                    result, _, error, calls = self.invoke_main(directory, output, [])
                    self.assertEqual((result, calls), (1, 0))
                    self.assertIn("不能同时转写", error)
                    self.assertFalse(output.exists())
                    self.assertFalse(output.with_suffix(".txt.checkpoint.json").exists())
                with module.acquire_provider_lock():
                    pass

    def test_from_scratch_preserves_old_output_until_successful_resume(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            output.write_text("校对稿")
            checkpoint = Path(str(output) + ".checkpoint.json")
            checkpoint.write_text("old checkpoint")
            result, _, error, calls = self.invoke_main(
                directory, output, [], ("--from-scratch", "--ffmpeg", str(Path(directory) / "missing"))
            )
            self.assertEqual((result, calls), (1, 0))
            self.assertIn("找不到 ffmpeg", error)
            self.assertEqual(output.read_text(), "校对稿")
            self.assertEqual(checkpoint.read_text(), "old checkpoint")

            result, _, _, _ = self.invoke_main(directory, output, ["一", KeyboardInterrupt()], ("--from-scratch",))
            self.assertEqual(result, 130)
            self.assertEqual(output.read_text(), "校对稿")
            result, _, _, calls = self.invoke_main(directory, output, ["二", "三"])
            self.assertEqual((result, calls), (0, 2))
            self.assertEqual(output.read_text(), "一\n\n二\n\n三\n")

    def test_edit_during_staging_is_not_overwritten(self):
        for redo in [False, True]:
            with self.subTest(redo=redo), tempfile.TemporaryDirectory() as directory:
                output = Path(directory) / "video.txt"
                if redo:
                    output.write_text("旧稿")
                make_temp = module.tempfile.mkstemp

                def edit_after_creation(*args, **kwargs):
                    result = make_temp(*args, **kwargs)
                    if kwargs["prefix"] == "video.txt.":
                        output.write_text("正在编辑")
                    return result

                with patch.object(module.tempfile, "mkstemp", side_effect=edit_after_creation):
                    result, _, _, _ = self.invoke_main(
                        directory, output, ["一", "二", "三"], ("--from-scratch",) if redo else ()
                    )
                self.assertEqual(result, 1)
                self.assertEqual(output.read_text(), "正在编辑")
                self.assertFalse(list(Path(directory).glob("*.part")))

    def test_failed_final_replace_can_resume_without_redoing_audio(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            output.write_text("旧稿")
            replace = module.os.replace

            def fail_publication(source, dest):
                if dest == output:
                    raise OSError("disk full")
                replace(source, dest)

            with patch.object(module.os, "replace", side_effect=fail_publication):
                result, _, error, _ = self.invoke_main(directory, output, ["一", "二", "三"], ("--from-scratch",))
            self.assertEqual(result, 1)
            self.assertIn("disk full", error)
            self.assertEqual(output.read_text(), "旧稿")
            self.assertFalse(list(Path(directory).glob("*.part")))
            result, _, _, calls = self.invoke_main(directory, output, [])
            self.assertEqual((result, calls), (0, 0))
            self.assertEqual(output.read_text(), "一\n\n二\n\n三\n")

    def test_input_output_and_checkpoint_must_be_distinct(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            video = root / "video.mp4"
            video.write_bytes(b"source")
            output = root / "video.txt"
            output.write_bytes(b"old")
            alias = root / "link"
            alias.symlink_to(video)
            hard = root / "hard"
            hard.hardlink_to(output)
            missing = root / "new.txt"
            for dest, checkpoint in (
                (video, root / "cp"), (alias, root / "cp"), (output, video),
                (output, alias), (output, hard), (missing, root / "sub" / ".." / missing.name),
            ):
                with self.subTest(output=dest, checkpoint=checkpoint):
                    result, _, error, calls = self.invoke_main(
                        directory, dest, ["一", "二", "三"], ("--from-scratch", "--checkpoint", str(checkpoint))
                    )
                    self.assertEqual((result, calls), (1, 0))
                    self.assertIn("路径", error)
                    self.assertEqual(video.read_bytes(), b"source")
                    self.assertEqual(output.read_bytes(), b"old")
                    self.assertTrue(alias.is_symlink())
                    self.assertTrue(hard.samefile(output))
                    self.assertFalse(missing.exists())

    def test_completed_rerun_protects_edits_and_can_restore_missing_output(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            self.assertEqual(self.invoke_main(directory, output, ["一", "二", "三"])[0], 0)
            with patch.object(module.os, "replace") as replace:
                self.assertEqual(self.invoke_main(directory, output, [])[0], 0)
                replace.assert_not_called()
            output.write_text("人工修改")
            result, _, error, calls = self.invoke_main(directory, output, [])
            self.assertEqual((result, calls), (1, 0))
            self.assertIn("--from-scratch", error)
            self.assertEqual(output.read_text(), "人工修改")
            output.unlink()
            self.assertEqual(self.invoke_main(directory, output, [])[0], 0)
            self.assertEqual(output.read_text(), "一\n\n二\n\n三\n")

    def test_interrupted_redo_does_not_authorize_overwriting_later_edits(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            output.write_text("旧稿")
            self.invoke_main(directory, output, ["一", KeyboardInterrupt()], ("--from-scratch",))
            output.write_text("人工修改")
            result, _, error, calls = self.invoke_main(directory, output, ["二", "三"])
            self.assertEqual((result, calls), (1, 0))
            self.assertIn("--from-scratch", error)
            self.assertEqual(output.read_text(), "人工修改")

    def test_redo_rechecks_output_before_publishing(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            output.write_text("旧稿")

            def edit_during_recognition(*args, **kwargs):
                output.write_text("同时校对")
                return "识别文字"

            result, _, error, _ = self.invoke_main(directory, output, edit_during_recognition, ("--from-scratch",))
            self.assertEqual(result, 1)
            self.assertIn("输出文件已修改", error)
            self.assertEqual(output.read_text(), "同时校对")

    def test_rejections_pause_without_retry_and_keep_progress(self):
        for reason in ("HTTP 403", "429", "Rate_Limited", "Too Many Requests", "触发限流", "请求过于频繁"):
            with self.subTest(reason=reason), tempfile.TemporaryDirectory() as directory:
                output = Path(directory) / "video.txt"
                result, stdout, error, calls = self.invoke_main(
                    directory, output, ["一", module.TranscriptionError(reason)] * 3, ("--retries", "2")
                )
                self.assertEqual((result, calls), (1, 2))
                self.assertIn(reason, error)
                self.assertIn("暂停", stdout + error)
                self.assertNotIn("秒后重试", stdout)
                checkpoint = Path(str(output) + ".checkpoint.json")
                self.assertEqual(json.loads(checkpoint.read_text())["completed_segments"], 1)
                self.assertFalse(output.exists())

    def test_reports_coverage_empty_segments_and_overlap(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            result, stdout, _, _ = self.invoke_main(directory, output, ["第一段", "", "末段"])
            self.assertEqual(result, 0)
            self.assertIn("PCM 覆盖范围: 00:00:00 - 00:00:24", stdout)
            self.assertIn("3/3 段", stdout)
            self.assertIn("第 2 段无文本", stdout)
            self.assertIn("重叠", stdout)
            self.assertIn("核对", stdout)
            self.assertNotIn("第一段", stdout)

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
