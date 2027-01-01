# Changelog

## 0.3.0 — 2027-01-01

- Added capability-aware native audio delivery. `read_video` queries `llm.resolveModelInfo` for the current provider/model and checks whether `inputModalities` includes `audio`.
- `audio.mode` now accepts `auto`, `native`, and `attachment`. `auto` returns a native audio block when the route supports it; `native` fails explicitly when unsupported, unverified, or too large; `attachment` always returns a WAV file.
- Native delivery returns a DSH `audio` content block plus an `audio_read result:` handoff marker. The subscription plugin's `chatgpt-api` adapter projects this into a user audio message and serializes it as Responses API `input_audio`.
- Added the subscription plugin's 50 MiB inline data-URL limit check. Auto falls back to attachment above the limit; native errors.
- Verified on DSH 0.3.0-rc.5 with ChatGPT API / GPT-6.3 Astra: a hidden English phrase spoken in synthetic audio was transcribed correctly through the native path. DeepSeek V4.1 Flash still falls back to `attachment_only`.
- Expanded the test suite to 14 tests, including capability gating, native audio blocks, bridge markers, size limits and explicit fallbacks.

## 0.2.0 — 2027-01-01

- Fixed generated WAV headers: FFmpeg now writes a seekable temporary file; RIFF and data chunk lengths are verified before an attachment is published. Removed the pipe output that left both lengths at `0xFFFFFFFF`.
- Added `audio` options: `mode`, `quality` (`balanced`, `speech`, `original`), zero-based track selection, and explicit sample-rate/channel overrides.
- Added observable audio delivery state (`attachment_only`, `requested_mode`, `effective_mode`, `fallback_reason`, `audio_input_supported: null`). `audio.mode: "native"` fails explicitly instead of silently falling back.
- Expanded metadata-only results with file/container information, video stream details, all audio tracks, subtitle tracks and chapters when available.
- Added regression tests for WAV chunk lengths, optional chunks, audio quality/channel behavior and unsupported audio modes.

## 0.1.0 — 2027-01-01

- Extracted the local video reader from `@eddyskywalker/dsh-chatgpt-subscription` into the standalone `read_video` DSH tool.
- Added bundled Windows x64 FFmpeg/ffprobe fallback, session-relative paths, metadata-only reads, timestamped frames and a WAV audio attachment.
