---
name: bilibili-download
description: Download accessible Bilibili videos as MP4 using the public player API and parallel HTTP Range requests. Use when asked to download, save, or archive a Bilibili video, BV/AV id, or 分P, including when JSON output or a custom output directory is needed. Does not bypass login, VIP, region, or playback restrictions.
---

# Bilibili Download

Download accessible Bilibili videos with the bundled executable `scripts/bilibili-download`. All commands below run from this skill directory; use the script's absolute path if running elsewhere.

## Usage

```sh
./scripts/bilibili-download --help
./scripts/bilibili-download 'https://www.bilibili.com/video/BV.../' --json
```

Supported inputs are a Bilibili video URL, a `BV...` id, or an `AV`/`av` id. The script resolves the public player API, downloads the progressive MP4 with parallel HTTP Range requests, and writes one file.

Useful options:

- `--output-dir DIR`: choose the destination directory.
- `--output FILE`: set the exact output file path, overriding `--output-dir` and the generated filename.
- `--page N`: choose a multipart page (1-based). Without it, the URL's `p` query parameter or page 1 is used.
- `--quality QN`: request a quality (default `64`, 720P; higher values require appropriate account permissions).
- `--workers N` / `--chunk-size-mib N`: tune concurrency and Range chunk size.
- `--cookie STRING`: optional cookie for media already accessible to that account. Keep credentials out of committed files and logs.
- `--force`: overwrite an existing output file.
- `--json`: emit a single JSON line with `ok`, `output`, `bytes`, and timing fields; on failure emit `{"ok": false, "error": ...}` and exit 1.

The default output directory is `/storage/disk1/videos/cooking`. Pass `--output-dir` on machines without that path, for example `--output-dir ./downloads`.

## Behavior and boundaries

- Only download media the user is authorized to access. Report login, VIP, region, or access-rights failures accurately; do not attempt to bypass them.
- Existing output files are reused/reported instead of overwritten unless `--force` is passed.
- DASH-only streams and videos split into multiple progressive segments are reported as errors rather than silently producing an incomplete file. Use a DASH-capable/ffmpeg tool for those cases.
- Keep cookies and full signed media URLs out of responses and repository files.

## Verify the result

A successful command exits `0` and reports a non-empty output path. Check that the file exists and is non-empty, and use `ffprobe` when duration or audio/video streams need confirmation:

```sh
ffprobe -v error -show_entries format=duration,size -show_entries stream=codec_type,codec_name -of json 'PATH_TO_VIDEO.mp4'
```

Report the actual output path, video id/page, file size, and status. Do not claim success from progress output alone.
