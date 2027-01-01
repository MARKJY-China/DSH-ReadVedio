# 本地视频读取

为 DSH 的所有模型添加通用 **`read_video`** 工具：先读取本地视频元数据，再按时间段抽取带时间戳的 JPEG 画面和 WAV 音轨。读取核心从 `@eddyskywalker/dsh-chatgpt-subscription` 的本地 `video_read` 实现中提取，本身不依赖订阅线路；若当前模型声明了音频输入（例如订阅插件的 ChatGPT API → GPT-6.3 Astra），或命中本插件经实机验证的 pi-ai 音频桥（efgpt-free / GPT-6.3 Astra → Responses），工具会把音轨作为原生 `input_audio` 交付，否则回退 WAV 附件。

0.5.0 起，模型设置页还会在每个 Provider 卡片内提供“视频输入 / 视频 / Codex”权限。勾选视频后再勾选 Codex，插件会给该模型提供 Codex 形状的普通函数工具 **`video_read`**（`metadata` / `read` 两阶段、不透明 `video_id`、`frames.fps/size/crop` 和音视频 modality）。

## 与原插件的区别

- 原插件提供 `video_read`，只对特定线路上的 GPT-6.3 Astra 开放，并配合 Responses API 的客户端 `video_read` 协议工作。
- 本插件保留 **`read_video`**，是普通 DSH 工具；任意模型都可以在正常函数调用中使用。0.5.0 新增的 `video_read` 也是普通函数工具，但只在模型设置页同时勾选“视频”和“Codex”的 provider/model 上暴露。
- 本插件不修改原订阅插件，也不要求卸载它。订阅插件的 `codex-chatgpt`、`chatgpt-api`、`sub2api`、`command-code` 线路已有自己的 `video_read`；本插件在这些 Provider 上不重复提供同名工具（即使勾选 Codex 也不会额外暴露），以免同名冲突。其他 Provider 的勾选不受影响。

## 能力

- 先调用 `metadata_only=true` 获取基础字段，并查看文件大小、容器/码率、视频流详情、全部音轨、字幕轨和章节（视频提供这些信息时）。
- 按时间范围抽帧，返回按时间排序的图片附件；默认 1 fps、默认最多 10 秒。
- 可选返回标准 RIFF/WAV 音轨附件；默认 `balanced`（24 kHz 单声道 16-bit PCM），另可选 `speech`、`original` 或自定义采样率/声道数。
- 可选选择音轨；元数据列出从 0 开始的 `track` 与容器 `stream_index`。
- 自动按当前模型声明的输入模态或已验证的 pi-ai 音频桥选择音频交付：`auto` 在支持音频时返回原生 `audio` 块，否则回退 WAV 附件；`native` 强制要求，`attachment` 强制文件。原生路径已对 ChatGPT API → GPT-6.3 Astra 与 efgpt-free → GPT-6.3 Astra 实测。
- 支持指定帧宽高、裁剪区域和帧率。
- 单次最多 64 帧、300 秒音轨，帧率最高 8 fps，帧长边最高 2048 px。
- 不复制原视频；只把请求范围内的帧和音轨保存为 DSH 附件。
- WAV 写入可回写临时文件后再校验发布，RIFF/data 长度正确；解析器按块遍历，能处理 LIST/JUNK 等可选块与奇数长度填充。
- 模型设置页的 Provider 卡片扩展区提供“视频输入”面板：所有可路由模型都列在其中，可逐个勾选“视频”；勾选后显示“Codex”复选框。配置保存到本插件，修改即时生效。
- `video_read` 支持 Codex 形状的 `metadata` / `read` 两阶段调用：metadata 返回不透明 `video_id` 和视频元数据；read 可按 `frames.fps`、`frames.size`、`frames.crop` 及 `modalities` 读取片段。重复的 metadata/read 请求命中进程内结果缓存。

## 安装与启用

在 DSH 的 **插件 → 添加插件** 中选择本地目录 `dsh-video-read`。启用 **本地视频读取** 后，下一次模型步骤就能看到 `read_video`。

安装或更新后，打开 **设置 → 模型**。每个 Provider 卡片内的 **视频输入** 区会列出该 Provider 的可路由模型：先勾选 **视频**，随后会出现 **Codex**；勾选 Codex 后，该 provider/model 会在下一次模型步骤获得 `video_read` 工具。选择保存在插件配置的 `videoModels` / `codexModels`（`provider/model` 字符串数组）中，并由 DSH 的模型设置保存流程持久化。

如果刚添加的 Provider 还没进入模型目录，面板会回退读取该 Provider 在 settings 中已配置的 `models` 列表，并在 `settings/document-updated` 后刷新目录；无需重启或重新打开插件。

DSH 原版的文本/图片复选框属于核心 UI，没有逐模型插件插槽；本插件使用 Models 设置页官方开放的 `settings.models.provider-card` 扩展区，因此不会修改 DSH 本体，也不会伪装原版 `inputModalities`。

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

### Codex 风格 `video_read`

当某模型同时勾选“视频”和“Codex”时，它还会获得 Codex 形状的普通函数工具 `video_read`。先读取元数据：

```json
{ "action": "metadata", "path": "D:\\Media\\demo.mp4" }
```

结果会返回 `video_id`（不透明 ID）和元数据。随后用这个 ID 读取片段：

```json
{
  "action": "read",
  "video_id": "vid1_...",
  "start_seconds": 10,
  "end_seconds": 20,
  "modalities": ["frames", "audio"],
  "frames": { "fps": 1, "size": { "width": 768, "height": 432 } },
  "audio": { "quality": "balanced" }
}
```

- `frames` 采用 Codex 的 `{ fps, size, crop }` 形状；`modalities` 默认 `["frames"]`，可设为 `["frames"]`、`["audio"]` 或两者。
- 首次 metadata 可以用 `path` 获取 `video_id`；之后只需 `video_id`。两者都是可选字段，同时提供时优先 `video_id`。
- `audio` / `frames` 只有在对应 modality 被请求时才传递到底层；只请求 `frames` 时附带无关的 `audio` 对象不会报错，反之亦然。
- `video_id` 是路径的稳定不透明编码，可在同一会话或后续调用中重复引用；它不是安全边界，能调用 `read_video` 的文件路径规则同样适用。
- metadata 与相同参数的 read 结果在插件进程内按“路径 + 文件 mtime/size + 参数”缓存，最多保留 32 条元数据和 32 条 read 结果；文件变化会使对应缓存失效。这是进程内结果缓存，不是持久索引或逐帧解码缓存。
- `video_read` 是 Codex 形状的普通 DSH 函数工具，不是 Responses API 的原生 `video_read` 工具类型。e-flowcode 的原生 `video_read` 工具声明实测返回 400；本实现不依赖该协议，因此任意勾选模型都能通过正常函数调用使用它。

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
- `mode: "auto"`（默认）：当前模型/线路的 `inputModalities` 含 `audio`，或当前 provider/model 命中已验证的 pi-ai 音频桥，且 WAV 未超过内联上限时，返回原生音频块并发送 `input_audio`；否则回退为 WAV 文件附件。`audio.delivery` 写明 `requested_mode`、`effective_mode`（`native` 或 `attachment`）、`delivery_status`、`fallback_reason`、`audio_input_supported`、`transport`（直接 DSH 块为 `dsh-audio-block`，pi-ai 桥为 `pi-ai-audio-bridge`），以及探测到的 `provider`/`model`。
- `mode: "native"`：强制原生交付。模型不支持、能力未知或音频过大时返回明确错误，不会偷偷降级。`mode: "attachment"`：始终只返回 WAV 文件。
- 原生交付成功时 `effective_mode: "native"`、`delivery_status: "native_audio_block_returned"`、`audio_input_supported: true`。工具结果包含原生 `audio` 块和一条 `audio_read result:` 兼容标记；订阅插件的 `chatgpt-api` 适配器把该块投影为用户音频消息并序列化为 `input_audio`。同时保留 `file` 块以兼容旧调用。
- **efgpt-free pi-ai 音频桥**：DSH `0.3.0-rc.5` 的 `dsh-llm-pi-ai` 只允许 `text`/`image` 模态，且 `resolveModelInfo().inputModalities` 对 efgpt-free 仍为 `["text","image"]`；它的内容转换也会忽略 `audio` 块。插件对明确验证过的路由（provider `efgpt-free`、model `gpt-6.3-astra`、api `openai-responses`、baseURL `https://e-flowcode.cc/v1`）检查实际适配器协议后，使用 `pi-ai-audio-bridge` 把 read_video 的音频块搬到请求级用户占位符，再在 pi-ai 的 `onPayload` 中替换为 Responses API 的 `input_audio.audio_url`。该能力与直接声明的 `inputModalities: audio` 是两条独立通路；仅凭模型名称不会放行。
- e-flowcode 实测限制：`/v1/chat/completions` 无论传原始 base64 还是 data URL 形式的 `input_audio`，模型都回复“没有收到音频”；`/v1/responses` 的 `input_audio.audio_url` 则成功转写隐藏随机短语。因此 `efgpt-free` 的 provider 必须使用 `api: openai-responses`（示例见 `docs/IMPLEMENTATION_REPORT.md`）；改回 `openai-completions` 时桥的协议检查失败，自动降级到 WAV 附件。
- 原生内联上限与订阅插件一致：整个 base64 data URL 不超过 50 MiB（对 `audio/wav` 约 39.3 MB 原始 WAV）。超限时 `auto` 回退，`native` 报错；可缩短范围或改用 `balanced`/`speech`。
- `audio.format` 返回实际输出的采样率、声道数、位深、采样帧数和时长；`audio.source` 与 `audio.conversions` 披露源采样率/声道以及是否重采样或混声道。

### 输出

工具先返回一段 `read_video result: ...` 的 JSON 摘要，随后附带按时间排序的 JPEG 图片块。请求音轨时，支持音频的模型在 `auto` 下会收到原生 `audio` 块（`chatgpt-api` 路径由订阅插件投影，`efgpt-free` 路径由 `pi-ai-audio-bridge` 投影为 `input_audio`）；不支持时只附带 `file` 块和摘要。摘要中给出 `quality`、`track`、`format`、`source`、`conversions` 和 `delivery`。`delivery` 是模型是否具备原生音频路径的可观测状态；没有 `native` 交付时不要声称模型听到了声音。

## 兼容性与限制

- 已验证环境：DSH `0.3.0-rc.5`、Windows x64；原生音频已对 ChatGPT API / GPT-6.3 Astra 与 efgpt-free / GPT-6.3 Astra（Responses）通过隐藏短语盲测；切换协议后 efgpt-free / GPT-6.2-sol 的 DSH Responses 文本仍返回 OK；非音频模型（DeepSeek V4.1 Flash）自动回退为附件。
- 帧以普通图片块返回，因此抽帧需要所选模型支持图片输入。纯文本模型仍可使用 `metadata_only=true`。
- 插件自身不发起网络请求。工具返回的帧、摘要和音频附件会按 DSH 的正常上下文流程交给当前模型；请只读取有权交给该模型的视频。
- 原生音频必须经过两条已核实路径之一：当前模型/线路在 `inputModalities` 中声明 `audio`，或实际 pi-ai 适配器满足本插件已验证的路由表（provider + model + protocol + baseURL）。不会仅凭模型名称判定能力。原生 `auto` 会把音频字节内联发送给当前模型供应商；只对信任的模型/线路使用，不想发送时选 `mode: "attachment"`。
- `chatgpt-api` 路径依赖订阅插件 2.14.0 的 `audio_read result:` 工具结果投影约定；`efgpt-free` 路径依赖 DSH `dsh-llm-pi-ai` 的 `streamWithSnapshot`/pi-ai `onPayload` 和 `llm.registration` 内部接口。DSH/pi-ai 升级后需重新核对；若接口变化，`supports()` 会返回 false 或请求明确失败，不会静默声称听到了。本插件不修改订阅插件。
- 绝对路径可读取 DSH 进程有权访问的本机文件；没有额外的目录白名单。
- 多时间点/多片段、精确帧编号/PTS、智能选帧、故事板和频谱图等更高级能力仍未实现；`video_read` 的 metadata/read 结果有进程内缓存，但不是持久索引或逐帧解码缓存。逐项状态见 `docs/IMPLEMENTATION_REPORT.md`。
- 原生 Responses `video_read` 工具类型仍不可用于 e-flowcode：仅添加 `{"type":"video_read"}` 工具声明会得到 400。当前的 Codex 选项是本地函数工具模拟，不是原生协议。
- 订阅插件的 `chatgpt-api`、`codex-chatgpt`、`sub2api`、`command-code` 线路由订阅插件自己提供 `video_read`；本插件在 `codexEnabled` 中主动跳过这些 Provider，避免两个插件在同一个 Agent 上注册同名工具。本插件不修改或关闭订阅插件的工具。

## 开发与验证

```powershell
node --test test/video-read.test.js
```

测试会使用随附 FFmpeg 生成合成视频，覆盖元数据、抽帧、音轨、WAV 块和长度检查、音频预设/转换、模型能力探测、原生音频块与回退、pi-ai 路由协议/baseURL 校验、工具音频块转占位符、Responses `input_audio` 替换、路径解析及范围限制。0.5.0 增加 `video_read` 的 `video_id`、Codex 形状 frames 参数映射、可选参数容错、缓存命中和视频/Codex 权限门槛测试（共 20 项）。

代码基于上游 `@eddyskywalker/dsh-chatgpt-subscription` 的 MIT 许可实现，来源与许可证见 `THIRD_PARTY_NOTICES.md`。
