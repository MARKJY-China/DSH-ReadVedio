# Changelog

## 0.5.1 — 2027-01-02

- Fixed newly added providers (for example a custom `llm-pi-ai` route) not showing the Video / Codex extension. The provider card now falls back to the provider's configured models from the settings namespace when `models.catalog()` has not caught up, reloads an empty catalog group once, and refreshes the catalog after `settings/document-updated`.
- Avoided a possible catalog retry loop on failed catalog reads by allowing one error retry per card mount.

## 0.5.0 — 2027-01-02

- Added model-level Video / Codex permissions in the Models settings page. Every provider card gets a Video input extension listing all routable models; checking Video reveals Codex, and checking both persists `videoModels` / `codexModels` and exposes the new `video_read` tool for that provider/model. The core text/image checkboxes are untouched.
- Subscription-plugin provider routes (`chatgpt-api`, `codex-chatgpt`, `sub2api`, `command-code`) keep their own `video_read`; this plugin skips registering a duplicate there.
- Added a Codex-shaped regular function tool `video_read`: `action: metadata|read`, opaque repeatable `video_id`, `frames.fps/size/crop`, `modalities`, optional audio options, and metadata/read results. `read_video` remains available.
- Made optional fields tolerant: frames-only calls ignore an incidental `audio` object and audio-only calls ignore `frames`; `path` and `video_id` can coexist, preferring the ID.
- Added in-process metadata and identical-read result caches keyed by canonical path, file mtime/size and read parameters; file changes invalidate them. This is not a persistent index or a per-frame decode cache.
- Added a client plugin half using the official `settings.models.provider-card` extension area, a volatile plugin Config schema (`@deepseek-ai/schemastery`), and 3 new tests (20 total) covering video_id mapping, permission gating and cache hits.

## 0.4.0 — 2027-01-01

- Added a pi-ai native audio bridge for `efgpt-free` / `gpt-6.3-astra` on the Responses protocol. Upstream probes showed Chat Completions ignored `input_audio` (both raw base64 and data URL), while Responses `input_audio.audio_url` was received and transcribed a hidden random phrase.
- Added an explicit verified-route check: the bridge is enabled only when the live pi-ai model's provider, model, protocol (`openai-responses`) and base URL match a verified route and the adapter exposes `streamWithSnapshot`. It is not inferred solely from the model name. The desktop profile's `efgpt-free` `api` is now `openai-responses`; text calls for `gpt-6.3-astra` and `gpt-6.2-sol` were verified.
- `audio.delivery` now reports `transport` (`dsh-audio-block` or `pi-ai-audio-bridge`). Existing routes without audio capability still fall back to `attachment_only` with the original reasons.
- The bridge moves audio blocks out of tool results into request-local user placeholders and swaps those placeholders for Responses `input_audio` parts at `onPayload`; it never silently drops a placeholder. A WAV attachment remains in the tool result for compatibility.
- Expanded the suite to 17 tests, including protocol/baseURL gating, placeholder transformation, payload replacement, and capability use when `resolveModelInfo` lacks `audio`.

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
