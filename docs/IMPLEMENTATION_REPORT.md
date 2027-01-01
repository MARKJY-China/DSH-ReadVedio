# read_video 优化实施报告

- 日期：2027-01-01
- 插件版本：0.3.0（本文前段记录 0.2.0 修复批次，0.3.0 原生音频批次见文末）
- 验证环境：DSH 0.3.0-rc.5，Windows x64
- 本轮范围：优先修复 WAV 正确性，再做低风险的音频质量、交付状态与元数据增强。

> **0.3.0 更新**：A03 原生音频输入已针对 ChatGPT API / GPT-6.3 Astra 实现并完成隐藏短语实机验证。下文标注“0.2.0 未实施”的 A03 / T03 属于基线记录；当前状态见文末“0.3.0 原生音频输入链路”。

## 现状 → 证据 → 模块 → 最小改动 → 验收

| 需求 | 实施前现状与证据 | 涉及模块 | 本轮最小改动 | 验收方法 |
| --- | --- | --- | --- | --- |
| A01 WAV 长度 | 1 秒音频返回 48,078 字节，但 RIFF 长度和 `data` 长度都是 `0xFFFFFFFF`；实际 PCM 只有 48,000 字节。`ffmpeg ... -f wav pipe:1` 的管道不可回写。 | `video-read.js` | 改让 FFmpeg 写临时 WAV，关闭编码器后读取；用按块遍历的 `inspectRiffWav` 校验 RIFF/data 长度才发布附件。 | 标准库 `wave`：声明 24,000 帧，实际读 24,000 帧；RIFF=48,070、data=48,000。Node 回归同时覆盖帧+音频、1 秒纯音频和可选块。 |
| A02 音频交付可观测 | 旧输出只给 `file`，没有交付状态；调用方无法区分“给了附件”和“模型听到了”。 | `video-tool.js` | 返回 `audio.delivery`：`requested_mode`、`effective_mode: "attachment"`、`delivery_status: "attachment_only"`、`fallback_reason`、`audio_input_supported: null`。`mode: "native"` 明确报错。 | 自动测试检查 attachment 与 auto 两种路径；没有把附件说成原生音频或听觉理解。 |
| A09 音频质量与音轨 | 旧实现写死 `-ac 1 -ar 24000`；48 kHz 双声道源始终被降采样、混为单声道。 | `video-read.js`、`video-tool.js` | 新增 `audio.quality`：`balanced` 24 kHz 单声道、`speech` 16 kHz 单声道、`original` 保留源采样率与声道；支持 `track` 和显式 `sample_rate`/`channels` 覆盖。返回实际格式、源信息和转换标志。 | 合成 48 kHz 双声道视频：`original` 得 48,000 帧/秒、双声道；默认 `balanced` 得 24,000 帧/秒、单声道；`speech` 得 16,000 帧/秒。 |
| A12 元数据（部分） | 旧 `probeVideo` 只返回时长、宽高、源帧率、has_audio。 | `video-read.js` | 增加文件大小、容器、总码率、开始时间、视频流详情、`audio_tracks`、`subtitle_tracks`、`chapters`；未知值用 `null`。 | metadata-only 测试检查 48 kHz/双声道/默认标志/相对流号与 video 字段。 |

保留的旧接口：`path`、`metadata_only`、`start_seconds`、`end_seconds`、`fps`、`width`、`height`、`crop`、`modalities` 及旧返回字段仍在；默认仍为 1 fps、10 秒、64 帧、300 秒音频上限。新增字段是增量扩展。没有用摘要去替代旧的顶层字段。

## 复现前后对照

在自制的 3 秒、160×90、5 FPS 视频上执行 0–1 秒、`modalities: ["audio"]`、默认 `balanced`：

| 检查项 | 修复前 | 修复后 |
| --- | ---: | ---: |
| 文件总字节数 | 48,078 | 48,078 |
| 实际 PCM 数据字节数 | 48,000 | 48,000 |
| RIFF 长度字段 | 4,294,967,295 (`0xFFFFFFFF`) | 48,070 |
| `data` 长度字段 | 4,294,967,295 (`0xFFFFFFFF`) | 48,000 |
| Python `wave.getnframes()` | 2,147,483,647（错误） | 24,000 |
| 实际采样帧数 | 24,000 | 24,000 |
| 可选块 | FFmpeg 管道产物含 `LIST` | 保留有效块，按块长度和奇数字节填充遍历 |

修复前数据来自本轮 `pipe:1` 复现；修复后来自工具实际返回的附件，并由 Python 3 标准库 `wave` 独立读取。没有把 44 或 78 字节当作固定头。

## 测试结果

命令：`node --test test/video-read.test.js`

- 0.2.0 批次 9 项全部通过（0 失败）；0.3.0 当前 14 项全部通过。
- 新增/覆盖：1 秒纯音频 WAV 头、2 秒帧+音频、标准库可读的 RIFF/data 长度、LIST/JUNK 可选块与奇数填充、不可用的 `native` 模式、无效音轨、音频参数缺少 `audio` modality、`balanced`/`speech`/`original` 的采样率与声道、转换标志、delivery 字段、路径解析、范围限制。
- 人工独立检查：Python `wave.open` 对 1 秒输出得到 `getnframes() == 24000`，逐块读出的真实帧数也是 24,000；RIFF=48,070，`data`=48,000。
- 固定测试素材在测试创建时由随附 FFmpeg 生成，不使用用户的私人视频。

### DSH 内实机回归

重载当前桌面 profile 的 `include:dsh-video-read` 后，用独立 DSH 子会话仅通过 `read_video` 调用 48 kHz 双声道的合成测试视频：

- metadata-only 返回 1 条 `audio_tracks`（track 0、stream_index 1、48,000 Hz、双声道、默认轨）以及 H.264、160×90、5 FPS、15 帧。
- `audio: {mode: "attachment", quality: "original"}` 返回 48,000 Hz、双声道、48,000 帧的 WAV（192,078 字节），`resampled=false`、`channels_mixed=false`，交付状态为 `attachment_only`。
- 默认 `balanced` 返回 24,000 Hz、单声道、24,000 帧的 WAV（48,078 字节），转换标志为 `resampled=true`、`channels_mixed=true`。
- 不传 `audio` 选项的旧调用仍正常，结果与默认预设一致。

## 验收清单对应

| 用例 | 状态 | 说明 |
| --- | --- | --- |
| T01 WAV 回归 | 通过 | 1 秒、2 秒、纯音频、帧+音频。 |
| T02 WAV 可选块 | 通过（解析器） | 真实 FFmpeg 输出含 LIST；另构造 JUNK/LIST 奇数长度块。 |
| T03 原生音频交付 | 0.2.0 未实施；0.3.0 已通过（见文末） | 独立通用工具当时只能返回附件；0.3.0 已针对 chatgpt-api / GPT-6.3 Astra 完成原生音频实测。 |
| T04 声道与采样率 | 部分通过 | 48 kHz 双声道 → 预设/原质量与转换标志已验证；没有单独构造左右不同提示音，也没有 passthrough。 |
| T05–T11、T13、T14 | 未实施 | 未新增精确帧索引/PTS、智能选帧、故事板、特征/频谱、缓存或运动分析。 |
| T12 元数据与轨道 | 部分通过 | 单音轨合成素材验证；多音轨、字幕、章节、旋转等只增加了读取逻辑，缺专门素材回归。 |
| T15 向后兼容 | 通过（自动测试） | 旧的参数与返回字段、默认 10 秒/1 fps 等语义保留；未用用户私人视频复测。 |

## 本轮未实施（按规格优先级）

- **A03 原生音频链路（0.2.0 基线）**：0.3.0 已针对 chatgpt-api / GPT-6.3 Astra 实现，见文末；其余线路尚未逐一实测。
- **A04/A07 多时间点、精确帧编号、真实 PTS**：旧 `timestamp_seconds` 仍是按请求区间计算的计划采样时刻，不是从解码帧读取的原始 PTS；不能把本轮改动理解为已实现精确帧定位。
- **A05/A06/A08/A10/A11**：场景/运动自适应选帧、去重、故事板、紧凑文本和频谱/特征分析仍待实现。
- **A13–A15**：长片分页、索引缓存、运动轨迹/光流尚未实现。
- **A12 余项**：多音轨、字幕导出、旋转和复杂章节没有专门测试；目前只新增了可用探测信息与 null 语义。

## 回退

本轮没有改变默认调用语义。可通过停用 `@local/dsh-video-read` 插件立即回退；文件可从 0.1.0 的 `read_video` 实现恢复。WAV 修复不引入新网络请求或新的付费服务。

## 0.3.0 原生音频输入链路

### 源码定位与改动

1. DSH 的 `llm.resolveModelInfo(provider, model)` 返回模型元数据；订阅插件 2.14.0 的 `chatgpt-api` 适配器在 `modelInfo()` 中为 `gpt-6.3-astra` 等模型把 `audio` 加入 `inputModalities`。
2. `read_video` 在本次调用的 session `requestContext()` / `requestHeader().config` 取得当前 `provider` / `model`，再调用 `resolveModelInfo()` 检查 `inputModalities.includes('audio')`。
3. 有音频能力时，`read_video` 输出原生 `audio` 内容块：

   ```json
   {"type":"audio","attachment":{"attachmentId":"…","mediaType":"audio/wav","bytes":48078,"name":"video-audio-0.000-1.000s.wav","origin":"dsh-file"}}
   ```

   同一工具结果还会附带一条 `audio_read result: {"source":"read_video","start_seconds":…,"end_seconds":…}` 文本标记。订阅插件的 `projectAudioReadHistory()` 以该前缀识别工具结果中的音频，把 `audio` 块搬到新的用户音频消息；随后 `chatgpt-api` 适配器的 `messageContent()` / `audioInputParts()` 将它序列化为 Responses API 的 `input_audio`（base64 data URL）。普通 `file` 块仍保留，旧调用和附件访问不受影响。
4. 没有音频能力、能力无法确认、或 WAV 超过订阅插件 50 MiB data URL 限制时，`auto` 回退到 `attachment_only` 并写明 `fallback_reason`；`audio.mode: "native"` 分别以 `VIDEO_READ_AUDIO_NATIVE_UNSUPPORTED`、`VIDEO_READ_AUDIO_NATIVE_UNVERIFIED` 或 `VIDEO_READ_AUDIO_TOO_LARGE` 明确失败，不伪造听觉结果。
5. 新增 `audio.delivery` 字段包含 `requested_mode`、`effective_mode`、`delivery_status`、`fallback_reason`、`audio_input_supported`、`provider`、`model`。原生成功时为 `effective_mode: "native"`、`delivery_status: "native_audio_block_returned"`、`audio_input_supported: true`。

### 实机验证

- 测试素材：160×90 的纯色视频，配以 Windows SAPI 合成的隐藏英文短语，文件名为通用的 `native-audio-blind-01.mp4`；提示词、文件名和工具摘要都没有包含该短语。
- 通过一个临时探针工具（不随仓库发布）实际调用 `read_video`，再通过 DSH `llm.stream` 调用 `chatgpt-api` / `gpt-6.3-astra`。返回：

  - `model_input_modalities: ["text","image","audio"]`
  - `delivery`: `requested_mode: "auto"`, `effective_mode: "native"`, `delivery_status: "native_audio_block_returned"`, `audio_input_supported: true`, `fallback_reason: null`, `provider: "chatgpt-api"`, `model: "gpt-6.3-astra"`
  - `audio_format`: WAV PCM16，24,000 Hz，单声道，83,968 帧，3.498667 秒
  - `content_types`: `["text","text","audio","file"]`；`bridge_text`: `audio_read result: {"source":"read_video","start_seconds":0,"end_seconds":10}`
  - 模型回答：`The hidden phrase is silver comet seven.`（`finish.kind: "stop"`，`inputTokens: 698`, `outputTokens: 12`）

  盲测能够转写出仅在音频中出现的短语，证明原生音频经 DSH/订阅插件链路真正抵达模型，而不只是文件附件。
- 对照：实际 DSH 的 DeepSeek V4.1 Flash（provider `rainyun-pro`）返回 `audio_input_supported: false`、`effective_mode: "attachment"`、`delivery_status: "attachment_only"`、`fallback_reason: "model_does_not_advertise_audio_input"`，没有收到可听音频，符合预期。
- 自动测试：`node --test test/video-read.test.js` 14 项全部通过；新增能力探测、原生 audio 块、桥接标记、显式 native 失败、自动回退与内联大小限制用例。
- 首次探针运行因测试脚本中的 assistant 消息缺少 DSH 必需的 `source` 元数据而报错；补齐测试消息结构后通过，未修改或绕过订阅插件。

### 已知边界

- 原生链路只在 DSH 0.3.0-rc.5 + 订阅插件 2.14.0 的 `chatgpt-api` / GPT-6.3 Astra 上实测；其他线路若也把 `audio` 列入 `inputModalities` 会走同一路径，但未逐一做端到端盲测。
- `chatgpt-api` 的桥接依赖订阅插件把 `audio_read result:` 工具结果中的音频块投影为 `input_audio` 的约定（2.14.0 已核对）；若订阅插件以后更改该实现，可能需要更新兼容标记。
- 原生 `auto` 会把音频数据内联发送给当前模型供应商。不希望音频被发送时，应选 `audio.mode: "attachment"`；该模式只返回 WAV 附件。
- 没有音频输入模态的模型仍只能收到附件，不能声称“听到了”。
