# 本地视频读取

为 DSH 的所有模型添加通用 **`read_video`** 工具：先读取本地视频元数据，再按时间段抽取带时间戳的 JPEG 画面和 WAV 音轨。它从 `@eddyskywalker/dsh-chatgpt-subscription` 的本地 `video_read` 实现中提取，但不再依赖订阅线路、ChatGPT API 或 GPT-6.3 Astra。

## 与原插件的区别

- 原插件提供 `video_read`，只对特定线路上的 GPT-6.3 Astra 开放，并配合 Responses API 的客户端 `video_read` 协议工作。
- 本插件提供 **`read_video`**，是普通 DSH 工具；任意模型都可以在正常函数调用中使用。工具名故意不同，原插件继续启用也不会重名。
- 本插件不修改原订阅插件，也不要求卸载它。

## 能力

- 先调用 `metadata_only=true` 获取基础字段，并查看文件大小、容器/码率、视频流详情、全部音轨、字幕轨和章节（视频提供这些信息时）。
- 按时间范围抽帧，返回按时间排序的图片附件；默认 1 fps、默认最多 10 秒。
- 可选返回标准 RIFF/WAV 音轨附件；默认 `balanced`（24 kHz 单声道 16-bit PCM），另可选 `speech`、`original` 或自定义采样率/声道数。
- 可选选择音轨；元数据列出从 0 开始的 `track` 与容器 `stream_index`。
- 支持指定帧宽高、裁剪区域和帧率。
- 单次最多 64 帧、300 秒音轨，帧率最高 8 fps，帧长边最高 2048 px。
- 不复制原视频；只把请求范围内的帧和音轨保存为 DSH 附件。
- WAV 写入可回写临时文件后再校验发布，RIFF/data 长度正确；解析器按块遍历，能处理 LIST/JUNK 等可选块与奇数长度填充。

## 安装与启用

在 DSH 的 **插件 → 添加插件** 中选择本地目录 `dsh-video-read`。启用 **本地视频读取** 后，下一次模型步骤就能看到 `read_video`。

本插件在 Windows x64 上随依赖安装 FFmpeg 和 ffprobe，不需要系统 PATH。解析顺序是：

1. 环境变量 `DSH_FFMPEG`、`DSH_FFPROBE` 指定的程序；
2. PATH 中的 `ffmpeg`、`ffprobe`；
3. 插件随附的 Windows x64 二进制（`@ffmpeg-installer/win32-x64`、`@ffprobe-installer/win32-x64`）。

## 使用

在对话里附上或 `@` 引用一个本地视频，然后让模型读取它，例如：

> 用 `read_video` 查看这个视频第 10 到 20 秒发生了什么，每秒一帧。

模型也可以直接传入绝对路径，或相对当前会话工作目录的路径。首次查看可先调用：

```json
{ "path": "D:\\Media\\demo.mp4", "metadata_only": true }
```

再读取一段：

```json
{
  "path": "D:\\Media\\demo.mp4",
  "start_seconds": 10,
  "end_seconds": 20,
  "fps": 1,
  "modalities": ["frames", "audio"]
}
```

### 参数

| 参数 | 说明 |
| --- | --- |
| `path` | 必填。本地视频路径，支持绝对路径或相对当前会话工作目录。 |
| `metadata_only` | 只返回元数据。 |
| `start_seconds` | 起始秒，默认 0。 |
| `end_seconds` | 结束秒（不含），默认起点后 10 秒，超出时长时截到片尾。 |
| `modalities` | `frames`、`audio` 或两者；默认 `["frames"]`。 |
| `fps` | 抽帧频率，默认 1，最大 8。 |
| `width`、`height` | 输出帧尺寸（像素）。只给一边时按比例缩放。 |
| `crop` | `{ x, y, width, height }`，源图像素坐标，缩放前裁剪。 |
| `audio` | 仅与 `modalities` 中的 `audio` 一起使用：`mode`、`quality`、`track`、`sample_rate`、`channels`。 |

### 音频质量与交付

传递 `modalities: ["audio"]` 时，默认可直接工作，输出与旧版兼容：24 kHz、单声道、16-bit PCM WAV。可以显式指定：

```json
{
  "path": "D:\\Media\\demo.mp4",
  "start_seconds": 23.5,
  "end_seconds": 24.5,
  "modalities": ["audio"],
  "audio": {
    "mode": "attachment",
    "quality": "original",
    "track": 0
  }
}
```

- `quality: "balanced"`：24 kHz、单声道，低成本默认值。
- `quality: "speech"`：16 kHz、单声道，面向语音内容。
- `quality: "original"`：保留源音轨的采样率与声道数，仍解码为 16-bit PCM WAV（有损源编码不会恢复为无损）。
- 显式 `sample_rate`（8000–192000）和 `channels`（1–8）覆盖预设；`track` 从 0 开始，是音轨序号，不是容器流号。
- `mode: "auto"` 或 `"attachment"`：当前独立工具只交付 WAV 附件。返回值中的 `audio.delivery` 会写明 `requested_mode`、`effective_mode`、`delivery_status: "attachment_only"`、`fallback_reason` 与 `audio_input_supported: null`。这只说明工具交付了附件，**不代表模型已经听到声音**。
- `mode: "native"` 会明确报错，不会偷偷降级；原生音频输入不在当前普通 DSH 工具链路的能力范围内。
- `audio.format` 返回实际输出的采样率、声道数、位深、采样帧数和时长；`audio.source` 与 `audio.conversions` 披露源采样率/声道以及是否重采样或混声道。

### 输出

工具先返回一段 `read_video result: ...` 的 JSON 摘要，随后附带按时间排序的 JPEG 图片块。请求音轨时还会附带一个 `file` 块，指向保存下来的 WAV 文件，并在摘要中给出 `quality`、`track`、`format`、`source`、`conversions` 和 `delivery`。没有原生音频输入的模型可以通过其他文件工具读取该 WAV，或让支持音频的模型处理它；当前工具不会声称模型已经听到声音。

## 兼容性与限制

- 已验证环境：DSH `0.3.0-rc.5`、Windows x64。
- 帧以普通图片块返回，因此抽帧需要所选模型支持图片输入。纯文本模型仍可使用 `metadata_only=true`。
- 插件自身不发起网络请求。工具返回的帧、摘要和音频附件会按 DSH 的正常上下文流程交给当前模型；请只读取有权交给该模型的视频。
- 绝对路径可读取 DSH 进程有权访问的本机文件；没有额外的目录白名单。
- 原生音频输入、多时间点/多片段、智能选帧、故事板、频谱图和缓存等更高级能力仍未实现；逐项状态见 `docs/IMPLEMENTATION_REPORT.md`。

## 开发与验证

```powershell
node --test test/video-read.test.js
```

测试会使用随附 FFmpeg 生成合成视频，覆盖元数据、抽帧、音轨、WAV 块和长度检查、音频预设/转换、路径解析及范围限制。

代码基于上游 `@eddyskywalker/dsh-chatgpt-subscription` 的 MIT 许可实现，来源与许可证见 `THIRD_PARTY_NOTICES.md`。
