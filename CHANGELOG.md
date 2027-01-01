# Changelog

## 0.2.0 — 2027-01-01

- Fixed generated WAV headers: FFmpeg now writes a seekable temporary file; RIFF and data chunk lengths are verified before an attachment is published. Removed the pipe output that left both lengths at `0xFFFFFFFF`.
- Added `audio` options: `mode`, `quality` (`balanced`, `speech`, `original`), zero-based track selection, and explicit sample-rate/channel overrides.
- Added observable audio delivery state (`attachment_only`, `requested_mode`, `effective_mode`, `fallback_reason`, `audio_input_supported: null`). `audio.mode: "native"` fails explicitly instead of silently falling back.
- Expanded metadata-only results with file/container information, video stream details, all audio tracks, subtitle tracks and chapters when available.
- Added regression tests for WAV chunk lengths, optional chunks, audio quality/channel behavior and unsupported audio modes.

## 0.1.0 — 2027-01-01

- Extracted the local video reader from `@eddyskywalker/dsh-chatgpt-subscription` into the standalone `read_video` DSH tool.
- Added bundled Windows x64 FFmpeg/ffprobe fallback, session-relative paths, metadata-only reads, timestamped frames and a WAV audio attachment.
