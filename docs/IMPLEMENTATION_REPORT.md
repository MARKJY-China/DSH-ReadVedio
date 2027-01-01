# read_video 优化实施报告

- 日期：2027-01-01
- 插件版本：0.5.1（本文前段记录 0.2.0 修复批次；0.3.0 音频、0.4.0 音频桥、0.5.0 Codex 视频与 0.5.1 新 Provider 修复见文末）
- 验证环境：DSH 0.3.0-rc.5，Windows x64
- 本轮范围：优先修复 WAV 正确性，再做低风险的音频质量、交付状态与元数据增强。

> **0.5.0 更新**：新增模型级“视频 / Codex”权限（Provider 卡片扩展区）与 Codex 形状的 `video_read` 工具；不修改 DSH 核心的文本/图片复选框。0.4.0 的 efgpt-free Responses 音频桥仍保持。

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

- 0.2.0 批次 9 项全部通过（0 失败）；0.3.0 为 14 项；0.4.0 当前 17 项全部通过。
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

## 0.4.0 efgpt-free / GPT-6.3 Astra 原生音频适配

### 证据与限制层级

2027-01-01 在 DSH desktop profile 中通过 credentials 解析 `EFGPT_FREE_API_KEY`（临时探针不输出密钥），直接请求 `https://e-flowcode.cc/v1`：

| 请求 | 返回 | 结论 |
| --- | --- | --- |
| `GET /models` | 200；`gpt-6.3-astra` 的 `supported_endpoint_types` 为 `["openai-response","chat-completions"]` | 端点可列出；模型元数据不声明音频模态，不能据此判断 audio 能力 |
| `POST /chat/completions` 纯文本 | 200；`OK`；`prompt_tokens=11` | Chat Completions 文本正常 |
| `POST /chat/completions` + `input_audio.input_audio.data`（原始 base64） | 200；模型回答“没有收到音频”；`prompt_tokens=65` | 该协议下模型没有收到可听音频 |
| `POST /chat/completions` + 同样内容的 data URL | 200；模型回答“没有收到音频”；`prompt_tokens=65` | 换成 data URL 仍未收到音频 |
| `POST /responses` + `input_audio.audio_url`（data URL） | 200；正确转写隐藏短语；`input_tokens=167`、`output_tokens=44` | 上游 Responses API 支持原生音频 |
| `POST /responses`（`gpt-6.2-sol`，纯文本） | 200；`OK` | 切换协议未破坏另一模型的 Responses 文本 |

音频测试素材是 Windows SAPI 合成的隐藏英文短语 `ginger cobalt harbor 59`，提示词与测试文件名不含该短语。上游 Responses 返回 `The hidden phrase is ginger cobalt harbor 五十九。`。该探测证明 `efgpt-free` 的音频限制在 **Chat Completions 协议**；同一账号的 **Responses API 支持音频**。

DSH `0.3.0-rc.5` 自身的限制也逐层核对过：

1. `dsh-llm-pi-ai` 的 `MODALITIES = Object.keys({ text: true, image: true })`，provider 配置 schema 的 `input` 数组只允许 `text`/`image`。
2. `PiAiAdapter.modelInfo()` / `resolveModel()` 直接展开 `model.input` 作为 `inputModalities`；`efgpt-free` 的模型配置为 `input: [text, image]`，所以即使上游 Responses 能收音频，`resolveModelInfo` 仍返回 `["text","image"]`。
3. `dsh-llm-pi-ai` 的 `userContent()` 只 `switch` 了 `text` 和 `image`，其他块（包括 `audio`）落到 `default: break`，会被静默丢弃。
4. 安装的 pi-ai `1.9.0` 的 `openai-completions` 实现没有 audio 分支，并把非 text 内容项当作 `image_url` 转换；仅修改模型名或源生声明并不能打通。

因此不能把 `audio_input_supported` 硬编码为 true，也不能仅凭模型名称放行。实现改为：先信 `inputModalities`；当它没有 audio 时，仅对经实机验证且当前真实适配器协议/baseURL 匹配的路由启用受控桥接。

### 改动

- 新增 `pi-ai-audio-bridge.js`：
  - `VERIFIED_PI_AI_AUDIO_ROUTES` 只记录一个已实测组合：provider `efgpt-free`、model `gpt-6.3-astra`、api `openai-responses`、baseURL `https://e-flowcode.cc/v1`。
  - `supports()` 每次从活着的 `llm.registration(provider).adapter` 读取模型描述，要求 api 为 `openai-responses`、baseURL 匹配、模型自身还没有声明 audio，并且 adapter 提供 `streamWithSnapshot`。改回 `openai-completions`、换 provider 或换 baseURL 都会自动失去桥接资格。
  - 监听 `llm/stream`，仅当路由通过上述核验且消息里真的有 `audio` 块时拦截；以 AsyncLocalStorage 保存本次调用的范围，包装 `PiAiAdapter.streamWithSnapshot`（包装方式参考 MIT 许可的 `huhu23333/dsh-astra-audio-input` v0.3.0）。
  - 在请求级把 tool 结果中的音频块搬出：连续 tool 结果组之后插入一条合成 user 消息，文本以 `Audio returned by read_video:` 开头并含随机 token；原 tool 消息去掉 audio 块但保留 text/file 块。若一条 user 消息本身带 audio 块则原位替换为 token。
  - 在 pi-ai 的 `onPayload` 阶段，将 Responses `input[]` 里 user 消息的 `input_text` token 拆分为 `{ "type": "input_audio", "audio_url": "data:audio/wav;base64,…" }`，保留前后文本位置。任何遗留或重复的 token 会抛错，绝不静默丢音频；原始 payload 不被修改。
  - 卸载时通过 `ctx.effect` 恢复 adapter 的 `streamWithSnapshot`。
- `index.js`：在 `inputModalities` 没有 audio 时再调用 `audioBridge.supports(provider, model)`；命中则返回 `audio_input_supported: true`、`transport: "pi-ai-audio-bridge"`，否则保持 false/unknown 和原有降级原因。直接由 DSH 声明 audio 的路径新增 `transport: "dsh-audio-block"`。
- `video-tool.js`：`audio.delivery` 新增 `transport`；`effective_mode`、`delivery_status`、回退原因和内联上限语义与 0.3.0 相同。
- `C:\Users\Administrator\.dsh\profiles\desktop\cordis.patch.yml`：只把 `llm-pi-ai.providers.efgpt-free.api` 从 `openai-completions` 改为 `openai-responses`（`baseURL`、`apiKeyEnv` 与模型列表不变）。改前的完整备份留在同目录的 `cordis.patch.before-efgpt-audio.bak`（不随包发布）。
- 回退方法：把 profile 中上述 `api` 改回 `openai-completions`。桥的 `supports()` 会因实际协议不匹配自动禁用，`read_video` 自动回到 `attachment_only`。回退前的有效 profile 片段：

  ```yaml
  - id: llm-pi-ai
    name: "@deepseek-ai/dsh-llm-pi-ai"
    config:
      providers:
        efgpt-free:
          apiKeyEnv: EFGPT_FREE_API_KEY
          api: openai-responses
          baseURL: https://e-flowcode.cc/v1
          models: [ ... ]
  ```

- 没有修改 DSH 源码、`app.asar`、全局 fetch 或 pi-ai 包本身。

### 实机验证

- 重新加载 `include:dsh-video-read` 前，排除了仅把配置切到 Responses 就能成功的前提：切换后 `llm.resolveModelInfo('efgpt-free','gpt-6.3-astra').inputModalities` 仍是 `["text","image"]`；DSH 路由的 `adapter_info.api` 已变为 `openai-responses`。
- 通过真实 `ctx.llm.stream`（经 pi-ai adapter）验证协议切换后的文本：`gpt-6.3-astra` 返回 `OK`、`finish.kind: "stop"`；`gpt-6.2-sol` 也返回 `OK`、`finish.kind: "stop"`。
- 端到端盲测：临时探针在已注册工具表中取得当前 `read_video`，传入 `efgpt-free` / `gpt-6.3-astra` 的 session `requestContext`，调用 `read_video({ path: "…/.work/efgpt-audio-video.mp4", start_seconds: 0, end_seconds: 4.4, modalities: ["audio"] })`，渲染其工具结果后，再用真实 `ctx.llm.stream` 以同一 provider/model 发送该段历史。返回：
  - `delivery`: `requested_mode: "auto"`、`audio_input_supported: true`、`transport: "pi-ai-audio-bridge"`、`provider: "efgpt-free"`、`model: "gpt-6.3-astra"`、`effective_mode: "native"`、`delivery_status: "native_audio_block_returned"`、`fallback_reason: null`
  - `content_types`: `["text","text","audio","file"]`
  - 模型回答：`ginger cobalt harbor 59`（与隐藏短语完全一致；此前同路径运行还返回过 `ginger cobalt harbor fifty-nine`）
  - `finish`: `{"kind":"stop"}`；最终运行 `usage`: `inputTokens: 1280`, `outputTokens: 31`, `totalTokens: 1311`
- 自动测试：`node --test test/video-read.test.js` 共 17 项全部通过。新增的用例覆盖：只有匹配的 provider/model/api/baseURL 才允许桥接、模型已声明 audio 时不由桥接重复处理、工具 audio 块到合成 user 占位符的迁移、`onPayload` 中 `input_audio` 替换、缺失/重复 token 的错误路径、以及 `resolveModelInfo` 没有 audio 时 `read_video` 通过 bridge 能力进入 native 路径。
- 既有非音频模型路径的自动降级测试仍在：`audio_input_supported: false` 时 `auto` 保持 `attachment_only`，`native` 明确报错。

### 已知边界

- 桥接只对已验证的 `efgpt-free` / `gpt-6.3-astra` / `openai-responses` 路由生效。其他 provider、模型或其他协议即使名字相同也不会自动启用；需要各自通过上游盲测后再加入 `VERIFIED_PI_AI_AUDIO_ROUTES`。
- DSH 内置的 `resolveModelInfo().inputModalities` 仍然是 `text`/`image`；音频桥是 `read_video` 的能力来源，不会欺骗 DSH 的其他模型能力判断。后续若 DSH 原生支持 pi-ai 音频，这里会在模型声明 audio 后自动跳过桥接。
- 桥接依赖 DSH `0.3.0-rc.5` 的 `llm.registration`、`PiAiAdapter.streamWithSnapshot` 及 pi-ai `onPayload` 内部接口；DSH/pi-ai 升级后应重跑 17 项测试和上述盲测。
- `gpt-6.2-sol` 在切换后只验证了 Responses 文本，没有验证其音频或图片；`efgpt` / `efgpt-cc` 等其他 provider 未切换也未验证。
- `auto` 的原生路径会把 WAV 内联发送给当前模型供应商；不愿发送音频时选 `audio.mode: "attachment"`。本次测试音频长度约 4.4 秒，体积约 54 KB MP4；大文件受既有 50 MiB data URL / 300 秒音频上限约束。

## 0.5.0 模型视频权限与 Codex 风格 video_read

### 需求与扩展点

用户要求在 DSH 原版模型配置列表增加“视频”选项，勾选后出现“Codex”，勾选 Codex 后为模型提供 `video_read` 工具；所有模型都可勾选。

核对 `@deepseek-ai/dsh-client-ui-settings-models` 源码后确认：原版 `ModelInputTypes.tsx` 的文本/图片复选框写死在核心 UI 中，没有逐模型插件插槽；官方扩展点只有 `settings.models.provider-card`（每个 Provider 卡片的扩展区）和 `settings.models.footer`。经确认采用 Provider 卡片扩展区，不修改 DSH 本体。

### 实现

- Host 新增 `Config`（依赖 `@deepseek-ai/schemastery ~3.20.1`）：
  - `videoModels: string[]`、`codexModels: string[]`，均为 `.volatile()`，元素是 `provider/model`。修改后插件即时生效，无需重启。
- 新增 `client.js` 并在 `package.json` 声明 `dsh.client`：
  - 注册 `settings.models.provider-card`，按 Provider 的 `adapterNs` 分发；先注册 `llm-pi-ai`，并从 `ctx.remote.llm.listConfigurableProviders()` 收集其余 settings namespace（当前包括 `llm-deepseek`、`llm-deepseek-account`）。
  - 通过 `ctx.remote.models.catalog()` 列出该 Provider 的全部可路由模型；每个模型显示“视频”复选框，勾选后显示“Codex”。
  - 状态读写走 `ctx.configForms.get('dsh-video-read')`：`form.mutate` 原子写入 `videoModels` / `codexModels`。禁用/只读状态、保存失败、无模型和 catalog 错误都有本地化提示；样式使用 `--dsw-alias-*` 主题 token。
  - 界面字典通过 `ctx.locale` 注册；中英文可用，其余内置语言暂用英文回退。
- `index.js`：
  - 使用 `ctx.tools.include({ get, getAll })` 动态提供 `video_read`；只有当前 Agent 的 `agent.model.current()` 的 `provider/model` 同时在 `videoModels` 和 `codexModels` 中时才暴露。旧的 `read_video` 仍全局可用。
  - 跳过订阅插件拥有的 `codex-chatgpt`、`chatgpt-api`、`sub2api`、`command-code` Provider，避免与订阅插件的同名 `video_read` 冲突；其他 Provider 不受影响。
  - 未修改 DSH 的 `inputModalities`，也没有把视频伪装成原生 DSH 模态。
- 新增 `video-read-tool.js`：
  - 工具名 `video_read`，参数 `action: metadata|read`、可选 `video_id` / `path`、`start_seconds`、`end_seconds`、`modalities`、`frames: { fps, size, crop }`、可选 `audio`。
  - `metadata` 返回元数据与 `video_id`；`read` 复用现有 ffprobe/ffmpeg 读取器。`video_id` 为 `vid1_` + canonical path 的 base64url，稳定可重复引用，不是安全边界。同时提供 path 和 video_id 时优先 video_id。
  - 兼容模型自动填充可选字段：仅当 modalities 包含 `frames` 才把 `frames` 映射到底层 fps/尺寸/裁剪；仅当 modalities 包含 `audio` 才传递 `audio`。因此仅请求 frames 时附带 audio 对象会被忽略，不再报 `audio options were provided but modalities does not include "audio"`。
  - 进程内缓存：metadata 与 read 各最多 32 条。key 包含 canonical path、文件 `mtimeMs`/`size`（read 还包含完整底层参数）；文件变化自然失效。这是结果缓存，不是持久索引或逐帧解码缓存。
- 这是一个 **Codex 形状的普通 DSH 函数工具**，不是 Responses API 的原生 `video_read` 工具类型。此前实测 e-flowcode 在 `/v1/responses` 仅添加 `{"type":"video_read"}` 工具声明就返回 400（client/server、stream/non-stream 均试过），因此不能用原生协议；本地普通函数工具可对所有勾选模型使用。

### 验证

- 自动测试：`node --test test/video-read.test.js` 共 **20 项全部通过**。0.5.0 新增：
  - `video_id` 编码/解码与无效 ID 拒绝；
  - Codex 形状 `frames.fps/size/crop` 到底层读取器的映射；
  - frames-only 附带 audio 被忽略、audio-only 附带 frames 被忽略、path+video_id 并存优先 ID；
  - 仅视频+Codex 同时勾选时暴露 `video_read`；
  - 相同 metadata/read 调用命中缓存，不重复调用底层读取器。
- 配置保存：真实 DSH 模型设置页操作后，profile `cordis.patch.yml` 的 `dsh-video-read.config` 已写入 `videoModels` 与 `codexModels`（用户实测勾选了 efgpt-free / efgpt / efgpt-cc 的 5 个模型）。客户端 Slot 注册已确认包含 `llm-pi-ai`、`llm-deepseek`、`llm-deepseek-account`。
- 用户在另一个会话中通过 efgpt-free 实测 `video_read` 成功，并反馈 frames-only + audio 参数的小问题；该问题已按上节修复并由自动测试覆盖。
- 缓存验证：测试中两次 metadata 调用只触发 1 次底层 execute，两次相同 read 只触发 1 次；修改文件 mtime/size 会得到不同 key。缓存不跨插件重启保留。

### 已知边界

- “视频/Codex”选项位于 Provider 卡片扩展区，不在原版文本/图片 fieldset 内部；这是 DSH 原版 UI 没有逐模型插槽所致。所有在模型目录中可路由的模型都会列出，可逐个勾选。
- 订阅插件拥有的 `codex-chatgpt`、`chatgpt-api`、`sub2api`、`command-code` 线路由其自己提供 `video_read`；本插件对这些 Provider 主动跳过（即使勾选 Codex 也不重复注册），避免同名工具冲突。当前 profile 的权限仅启用 efgpt 线路。
- 原生 Responses `video_read` / `input_video_reference` 仍不可用于 e-flowcode；本工具是协议形状模拟，不是服务端原生视频工具。
- `video_id` 是路径的不透明编码，不提供访问控制；仍受 `read_video` 的本地文件读取权限边界约束。
- 缓存是进程内结果缓存，不提供跨重启索引、随机 seek 索引或逐帧缓存；不同参数即使覆盖相同帧也会按不同 key 重新解码。

## 0.5.1 新建 Provider 的扩展区修复

### 问题

用户新建自定义 Provider `apikeyfan-gpt-lite` 后，Provider 卡片正常出现（位于 `llm-pi-ai` providers 下），但该卡片没有显示本插件的“视频输入 / 视频 / Codex”扩展区；既有 Provider 的扩展区正常。卡片槽 key（`llm-pi-ai`）和 Config schema 均正常，因此不是槽未注册或配置未加载。

### 根因与修复

- 组件的模型列表只取 `ctx.remote.models.catalog()` 的 `groups`。新 Provider 刚写入 settings 时，这个客户端目录可能尚未重新拉取；`groups` 没有该 Provider 时组件直接返回 `null`。
- 面板新增 settings fallback：当 catalog 没有该 Provider 时，使用 `ctx.configForms.describe()` 的当前 `namespaces`，按 Provider 的 `settingsNs` / `settingsPath` 找到配置对象的 `models` 数组（需要时再映射为 `{id,name}`）。这样新加入的 `llm-pi-ai` Provider 无需等待 catalog 刷新即可显示模型列表和复选框。
- 当 catalog 状态为 ready 但缺少该 Provider 时，每个卡片实例最多触发一次 `catalog.load(true)`（`useRef` 防止循环）；catalog 出错时也最多重试一次。
- 客户端额外监听 `settings/document-updated`，与原有的 `llm/adapters-updated` 一起刷新 catalog，使新增 Provider / 模型变更后现有卡片也能及时更新。
- 修复后客户端语法检查通过，20 项服务端测试仍全部通过。
