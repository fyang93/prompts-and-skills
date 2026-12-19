---
name: transcribe
description: Transcribe speech from any local audio or video file to text using the Doubao IME streaming ASR provider, with optional timestamps, progress output, retries, and checkpoint/resume. Use when asked to transcribe, caption, subtitle, or extract spoken text from recordings, podcasts, interviews, screen recordings, Bilibili videos, or other media files supported by ffmpeg.
---

# Transcribe Audio or Video

Transcribe any local audio or video file with the bundled executable `scripts/transcribe`. It uses ffmpeg to extract 16 kHz mono PCM and sends audio to the Doubao IME streaming ASR provider. This is not local Whisper: audio is sent to the provider's cloud endpoint, so only transcribe media the user is comfortable sending there. All commands below run from this skill directory; use the script's absolute path if running elsewhere.

## Usage

```sh
./scripts/transcribe --help
./scripts/transcribe '/path/to/recording.mp4' --timestamps
./scripts/transcribe '/path/to/audio.mp3' --output '/path/to/notes.txt'
```

Input can be any audio or video file readable by ffmpeg (for example mp4, mkv, mov, webm, mp3, m4a, wav, flac, ogg). By default the transcript is written beside the input as the same basename with `.txt`; use `--output` to choose another path. A checkpoint is kept next to the output as `<output>.checkpoint.json`.

If ffmpeg is not installed but Nix is available:

```sh
nix shell nixpkgs#ffmpeg --command ./scripts/transcribe '/path/to/recording.mp4' --timestamps
```

Requirements: `python3`, `ffmpeg`, and a discoverable libopus shared library. On Nix systems libopus is usually auto-discovered; otherwise pass `--libopus /path/to/libopus.so.0`. The provider script is downloaded once from `xifan2333/vinput-registry`, SHA-256 verified, and cached under `~/.cache/my-skills/`.

## Behavior and limits

- Audio is split into segments (default 60 ± 5 seconds with 5-second overlap) and streamed near real time. Expect long media to take close to or longer than its duration.
- Failed segments retry with bounded exponential backoff (default 5 retries, 30s to 300s). Completed segments are saved in the checkpoint, so rerunning the same command resumes from the next unfinished segment. Use `--from-scratch` only when explicitly intending to redo everything.
- `--timestamps` writes approximate segment ranges, not sentence-level captions. Overlap removal can occasionally keep or drop boundary text; check boundaries when precision matters.
- Keep provider sessions serial. Do not run multiple instances concurrently, rotate device identities, or randomize timing to evade limits.
- Progress lines go to stdout; the transcript itself is written atomically to the output file. Interrupting the process preserves the checkpoint.

## Verification

Confirm the command exits `0`, the output file exists and is non-empty, and the transcript covers the full recording (check timestamps/segment count when available). For media integrity, `ffprobe` can inspect the input. Report the actual output path, completion status, measured runtime, and any suspected ASR errors or coverage gaps. Never present a partial checkpoint as a complete transcript.
