# Third-party notices

## DSH ChatGPT Subscription video reader

`video-read.js` and `video-tool.js` are adapted from the local video reader in
[`Aa728848/dsh-chatgpt-subscription`](https://github.com/Aa728848/dsh-chatgpt-subscription),
commit `49eb92bba139202eafb3fe46e468cfcf4d00a0ec` (package version 2.15.0):

- `src/host/common/video-read.ts`
- `src/host/common/video-read-tool.ts`

The standalone version removes the subscription-specific `video_read` protocol
wiring, uses the ordinary DSH tool name `read_video`, adds session-relative
paths, and returns audio as a DSH file attachment instead of a custom audio
content block.

The upstream project is distributed under the MIT License:

```
MIT License

Copyright (c) 2026 DSH ChatGPT Subscription contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## DSH Astra audio input

The adapter wrapping, AsyncLocalStorage scope handling, and `onPayload`
placeholder replacement in `pi-ai-audio-bridge.js` follow the approach used by
[`huhu23333/dsh-astra-audio-input`](https://github.com/huhu23333/dsh-astra-audio-input)
v0.3.0 (MIT). The bridge here is narrower: it handles `read_video` audio blocks
and only activates for an explicitly verified provider/model/protocol/baseURL
route.

```
MIT License

Copyright (c) 2026 huhu233

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## FFmpeg binaries

The optional Windows x64 dependencies
`@ffmpeg-installer/win32-x64@4.1.0` and
`@ffprobe-installer/win32-x64@5.1.0` ship the FFmpeg and FFprobe executables.
Their package metadata declares GPLv3 / GPL-3.0 licensing. They are installed
as ordinary npm dependencies and are not modified by this plugin.
