import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'
import {
  createPiAiAudioBridge,
  prepareAudioMessages,
  replaceAudioTokens,
} from '../pi-ai-audio-bridge.js'
import {
  AUDIO_READ_BRIDGE_PREFIX,
  MAX_NATIVE_WAV_BYTES,
  NATIVE_AUDIO_MEDIA_TYPE,
  READ_VIDEO_SUMMARY_PREFIX,
  createReadVideoTool,
} from '../video-tool.js'
import {
  VIDEO_READ_LIMITS,
  VideoReadRefusal,
  inspectRiffWav,
  locateFfmpeg,
  normalizeVideoRead,
  runMediaCommand,
} from '../video-read.js'

let directory
let video

function attachments() {
  const images = []
  const files = []
  return {
    images,
    files,
    async saveImage(input) {
      images.push(input)
      return {
        attachmentId: `image-${images.length}`,
        mediaType: 'image/jpeg',
        bytes: input.data.byteLength,
        width: 160,
        height: 90,
        name: input.name,
      }
    },
    async saveFile(input) {
      files.push(input)
      return { attachmentId: `file-${files.length}`, name: input.name, bytes: input.data.byteLength }
    },
  }
}

function audioCapability(supported, reason) {
  return async () => ({
    audio_input_supported: supported,
    provider: 'chatgpt-api',
    model: 'gpt-6.3-astra',
    ...(reason === undefined ? {} : { reason }),
  })
}

before(async () => {
  const tools = await locateFfmpeg()
  assert.ok(tools, 'ffmpeg and ffprobe should be available')
  directory = await mkdtemp(join(tmpdir(), 'dsh-video-read-test-'))
  video = join(directory, 'fixture.mp4')
  await runMediaCommand(tools.ffmpeg, [
    '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=5:duration=3',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3',
    '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', '-ar', '48000',
    '-y', video,
  ], { timeoutMs: 60_000, maxBytes: 1024 * 1024 })
})

after(async () => {
  await rm(directory, { recursive: true, force: true })
})

test('metadata-only read reports the synthetic video metadata', async () => {
  const files = attachments()
  const tool = createReadVideoTool(files)
  const value = await tool.execute(
    { path: video, metadata_only: true },
    { signal: new AbortController().signal },
  )
  assert.equal(value.path, video)
  assert.equal(value.metadata.width, 160)
  assert.equal(value.metadata.height, 90)
  assert.equal(value.metadata.source_fps, 5)
  assert.equal(value.metadata.has_audio, true)
  assert.ok(Math.abs(value.metadata.duration_seconds - 3) < 0.05)
  assert.equal(value.metadata.audio_tracks.length, 1)
  assert.equal(value.metadata.audio_tracks[0].track, 0)
  assert.equal(value.metadata.audio_tracks[0].sample_rate, 48_000)
  assert.equal(value.metadata.audio_tracks[0].channels, 2)
  assert.equal(value.metadata.audio_tracks[0].is_default, true)
  assert.equal(value.metadata.audio_tracks[0].stream_index > 0, true)
  assert.equal(value.metadata.video.codec, 'h264')
  assert.equal(value.metadata.video.pixel_format, 'yuv420p')
  assert.equal(value.metadata.container.startsWith('mov,mp4'), true)
  assert.ok(value.metadata.file_size > 0)
  assert.equal(files.images.length, 0)
})

test('frame and audio reads return ordered images and a WAV attachment', async () => {
  const files = attachments()
  const tool = createReadVideoTool(files)
  const value = await tool.execute(
    { path: video, start_seconds: 0, end_seconds: 2, fps: 1, modalities: ['frames', 'audio'] },
    { signal: new AbortController().signal },
  )
  assert.deepEqual(value.frames.map(frame => frame.timestamp_seconds), [0, 1])
  assert.equal(files.images.length, 2)
  assert.equal(files.files.length, 1)
  assert.ok(value.audio.file.bytes > 44)
  assert.ok(files.files[0].data.byteLength > 44)
  const wav = inspectRiffWav(files.files[0].data)
  assert.equal(wav.riffSize, files.files[0].data.byteLength - 8)
  assert.equal(wav.data.size, files.files[0].data.byteLength - wav.data.offset)
  assert.equal(wav.frames, 48_000)
  assert.equal(wav.hasPartialFrame, false)
  assert.equal(wav.chunks.some(chunk => !['fmt ', 'data'].includes(chunk.id)), true)

  const content = tool.output.render({}, value)
  assert.equal(content.filter(block => block.type === 'image').length, 2)
  assert.equal(content.filter(block => block.type === 'file').length, 1)
  assert.ok(content[0].text.startsWith(READ_VIDEO_SUMMARY_PREFIX))
  const summary = JSON.parse(content[0].text.slice(READ_VIDEO_SUMMARY_PREFIX.length))
  assert.deepEqual(summary.frame_timestamps, [0, 1])
  assert.equal(summary.audio.bytes, value.audio.file.bytes)
  assert.equal(summary.audio.delivery.effective_mode, 'attachment')
  assert.equal(summary.audio.delivery.delivery_status, 'attachment_only')
  assert.equal(summary.audio.delivery.requested_mode, 'auto')
  assert.equal(summary.audio.delivery.audio_input_supported, null)
  assert.equal(typeof summary.audio.delivery.fallback_reason, 'string')
})

test('a one-second audio-only read produces a standard WAV with final RIFF and data lengths', async () => {
  const files = attachments()
  const tool = createReadVideoTool(files)
  const value = await tool.execute(
    { path: video, start_seconds: 0, end_seconds: 1, modalities: ['audio'] },
    { signal: new AbortController().signal },
  )
  assert.equal(files.images.length, 0)
  assert.equal(files.files.length, 1)
  const wav = inspectRiffWav(files.files[0].data)
  assert.equal(wav.format.audioFormat, 1)
  assert.equal(wav.format.sampleRate, 24_000)
  assert.equal(wav.format.channels, 1)
  assert.equal(wav.frames, 24_000)
  assert.equal(wav.data.size, 48_000)
  assert.equal(wav.riffSize, files.files[0].data.byteLength - 8)
  assert.equal(wav.chunks.some(chunk => chunk.size === 0xFFFFFFFF), false)
  assert.equal(value.end_seconds, 1)
})

test('audio quality presets preserve or convert sample rate and channels and expose delivery state', async () => {
  const cases = [
    { quality: 'balanced', sampleRate: 24_000, channels: 1, frames: 24_000, resampled: true, mixed: true },
    { quality: 'speech', sampleRate: 16_000, channels: 1, frames: 16_000, resampled: true, mixed: true },
    { quality: 'original', sampleRate: 48_000, channels: 2, frames: 48_000, resampled: false, mixed: false },
  ]
  for (const expected of cases) {
    const files = attachments()
    const tool = createReadVideoTool(files)
    const value = await tool.execute(
      {
        path: video,
        start_seconds: 0,
        end_seconds: 1,
        modalities: ['audio'],
        audio: { mode: 'attachment', quality: expected.quality },
      },
      { signal: new AbortController().signal },
    )
    const wav = inspectRiffWav(files.files[0].data)
    assert.equal(wav.format.sampleRate, expected.sampleRate)
    assert.equal(wav.format.channels, expected.channels)
    assert.equal(wav.frames, expected.frames)
    assert.equal(value.audio.format.sample_rate, expected.sampleRate)
    assert.equal(value.audio.format.channels, expected.channels)
    assert.equal(value.audio.format.frames, expected.frames)
    assert.equal(value.audio.quality, expected.quality)
    assert.deepEqual(value.audio.conversions, {
      resampled: expected.resampled,
      channels_mixed: expected.mixed,
    })
    assert.equal(value.audio.delivery.requested_mode, 'attachment')
    assert.equal(value.audio.delivery.effective_mode, 'attachment')
    assert.equal(value.audio.delivery.delivery_status, 'attachment_only')
    assert.equal(value.audio.delivery.fallback_reason, null)
    assert.equal(value.audio.delivery.audio_input_supported, null)
    assert.equal(value.audio.source.sample_rate, 48_000)
    assert.equal(value.audio.source.channels, 2)
  }
})

test('native audio mode is accepted and invalid audio options fail explicitly', async () => {
  const tool = createReadVideoTool(attachments())
  const metadata = (await tool.execute(
    { path: video, metadata_only: true },
    { signal: new AbortController().signal },
  )).metadata
  assert.equal(
    normalizeVideoRead({ modalities: ['audio'], audio: { mode: 'native' } }, metadata).audio.mode,
    'native',
  )
  assert.throws(
    () => normalizeVideoRead({ modalities: ['audio'], audio: { track: 1 } }, metadata),
    error => error instanceof VideoReadRefusal && error.message.includes('audio.track'),
  )
  assert.throws(
    () => normalizeVideoRead({ audio: { quality: 'speech' } }, metadata),
    error => error instanceof VideoReadRefusal && error.message.includes('modalities'),
  )
  const overridden = normalizeVideoRead(
    { modalities: ['audio'], audio: { quality: 'speech', sample_rate: 22_050, channels: 2 } },
    metadata,
  )
  assert.equal(overridden.audio.sample_rate, 22_050)
  assert.equal(overridden.audio.channels, 2)
})

test('auto delivers a native audio block and bridge marker when the model advertises audio input', async () => {
  const files = attachments()
  const tool = createReadVideoTool(files, { resolveAudioCapability: audioCapability(true) })
  const value = await tool.execute(
    { path: video, start_seconds: 0, end_seconds: 1, modalities: ['audio'], audio: { quality: 'balanced' } },
    { signal: new AbortController().signal },
  )
  assert.equal(value.audio.delivery.requested_mode, 'auto')
  assert.equal(value.audio.delivery.effective_mode, 'native')
  assert.equal(value.audio.delivery.delivery_status, 'native_audio_block_returned')
  assert.equal(value.audio.delivery.fallback_reason, null)
  assert.equal(value.audio.delivery.audio_input_supported, true)
  assert.equal(value.audio.delivery.provider, 'chatgpt-api')
  assert.equal(value.audio.delivery.model, 'gpt-6.3-astra')
  assert.equal(value.audio.native_attachment.mediaType, NATIVE_AUDIO_MEDIA_TYPE)
  assert.equal(value.audio.native_attachment.origin, 'dsh-file')
  assert.equal(value.audio.native_attachment.bytes, files.files[0].data.byteLength)
  assert.ok(MAX_NATIVE_WAV_BYTES > 30_000_000)

  const content = tool.output.render({}, value)
  const audioBlocks = content.filter(block => block.type === 'audio')
  assert.equal(audioBlocks.length, 1)
  assert.equal(audioBlocks[0].attachment.mediaType, NATIVE_AUDIO_MEDIA_TYPE)
  assert.equal(content.filter(block => block.type === 'file').length, 1)
  const bridge = content.find(block => block.type === 'text' && block.text.startsWith(AUDIO_READ_BRIDGE_PREFIX))
  assert.ok(bridge)
  const parsed = JSON.parse(bridge.text.slice(AUDIO_READ_BRIDGE_PREFIX.length))
  assert.equal(parsed.source, 'read_video')
  assert.equal(parsed.start_seconds, 0)
  assert.equal(parsed.end_seconds, 1)
})

test('explicit native audio fails clearly when the model is unsupported or unverified', async () => {
  for (const supported of [false, null]) {
    const files = attachments()
    const tool = createReadVideoTool(files, {
      resolveAudioCapability: audioCapability(
        supported,
        supported === false ? 'model_does_not_advertise_audio_input' : 'model_info_unavailable',
      ),
    })
    await assert.rejects(
      () => tool.execute(
        { path: video, start_seconds: 0, end_seconds: 1, modalities: ['audio'], audio: { mode: 'native' } },
        { signal: new AbortController().signal },
      ),
      error => error.code === (supported === false
        ? 'VIDEO_READ_AUDIO_NATIVE_UNSUPPORTED'
        : 'VIDEO_READ_AUDIO_NATIVE_UNVERIFIED')
        && error.message.includes('audio'),
    )
    assert.equal(files.files.length, 0)
  }
})

test('auto audio falls back to an attachment when the model lacks audio input', async () => {
  const files = attachments()
  const tool = createReadVideoTool(files, {
    resolveAudioCapability: audioCapability(false, 'model_does_not_advertise_audio_input'),
  })
  const value = await tool.execute(
    { path: video, start_seconds: 0, end_seconds: 1, modalities: ['audio'] },
    { signal: new AbortController().signal },
  )
  assert.equal(value.audio.delivery.requested_mode, 'auto')
  assert.equal(value.audio.delivery.effective_mode, 'attachment')
  assert.equal(value.audio.delivery.delivery_status, 'attachment_only')
  assert.equal(value.audio.delivery.fallback_reason, 'model_does_not_advertise_audio_input')
  assert.equal(value.audio.delivery.audio_input_supported, false)
  const content = tool.output.render({}, value)
  assert.equal(content.filter(block => block.type === 'audio').length, 0)
  assert.equal(content.filter(block => block.type === 'file').length, 1)
})

test('auto falls back and native errors when the WAV exceeds the native inline limit', async () => {
  const options = {
    resolveAudioCapability: audioCapability(true),
    maxNativeAudioBytes: 1000,
  }
  const files = attachments()
  const autoTool = createReadVideoTool(files, options)
  const value = await autoTool.execute(
    { path: video, start_seconds: 0, end_seconds: 1, modalities: ['audio'] },
    { signal: new AbortController().signal },
  )
  assert.equal(value.audio.delivery.effective_mode, 'attachment')
  assert.equal(value.audio.delivery.fallback_reason, 'audio_exceeds_native_inline_limit')
  await assert.rejects(
    () => autoTool.execute(
      { path: video, start_seconds: 0, end_seconds: 1, modalities: ['audio'], audio: { mode: 'native' } },
      { signal: new AbortController().signal },
    ),
    error => error.code === 'VIDEO_READ_AUDIO_TOO_LARGE',
  )
})

test('RIFF chunk walking accepts optional LIST/JUNK chunks and odd-length padding', () => {
  const fmtPayload = Buffer.alloc(16)
  fmtPayload.writeUInt16LE(1, 0)
  fmtPayload.writeUInt16LE(1, 2)
  fmtPayload.writeUInt32LE(24_000, 4)
  fmtPayload.writeUInt32LE(48_000, 8)
  fmtPayload.writeUInt16LE(2, 12)
  fmtPayload.writeUInt16LE(16, 14)
  const dataPayload = Buffer.alloc(600)
  dataPayload.writeInt16LE(1234, 0)
  const body = []
  function chunk(id, payload) {
    const header = Buffer.alloc(8)
    header.write(id, 0, 'ascii')
    header.writeUInt32LE(payload.byteLength, 4)
    body.push(header, payload)
    if ((payload.byteLength & 1) === 1) body.push(Buffer.alloc(1))
  }
  chunk('fmt ', fmtPayload)
  chunk('JUNK', Buffer.from([1, 2, 3]))
  chunk('LIST', Buffer.concat([Buffer.from('INFO'), Buffer.alloc(6)]))
  chunk('data', dataPayload)
  const bodyBuffer = Buffer.concat(body)
  const header = Buffer.alloc(12)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(bodyBuffer.length + 4, 4)
  header.write('WAVE', 8, 'ascii')
  const complete = Buffer.concat([header, bodyBuffer])
  const layout = inspectRiffWav(complete)
  assert.deepEqual(layout.chunks.map(chunk => chunk.id), ['fmt ', 'JUNK', 'LIST', 'data'])
  assert.equal(layout.chunks[1].size, 3)
  assert.equal(layout.frames, 300)
  assert.equal(layout.data.offset, 12 + (8 + 16) + (8 + 3 + 1) + (8 + 10) + 8)
})

test('the plugin registers read_video and resolves relative paths from the session directory', async () => {
  let registered
  const files = attachments()
  const ctx = {
    attachments: files,
    get(name) {
      return name === 'workingDirectory' ? { get: session => session.cwd } : undefined
    },
    tools: {
      register(tool) {
        registered = tool
        return () => {}
      },
    },
    effect(setup) {
      return setup()
    },
  }
  apply(ctx)
  assert.equal(registered.name, 'read_video')
  const value = await registered.execute(
    { path: 'fixture.mp4', metadata_only: true },
    { signal: new AbortController().signal, agent: { session: { cwd: directory } } },
  )
  assert.equal(value.path, video)
})

test('the plugin resolves the current route audio capability through llm.resolveModelInfo', async () => {
  let registered
  const calls = []
  const files = attachments()
  const ctx = {
    attachments: files,
    get(name) {
      if (name === 'llm') {
        return {
          async resolveModelInfo(provider, model, signal) {
            calls.push({ provider, model, signal })
            return { provider, model, inputModalities: ['text', 'image', 'audio'] }
          },
        }
      }
      if (name === 'workingDirectory') return { get: session => session.cwd }
      return undefined
    },
    tools: {
      register(tool) {
        registered = tool
        return () => {}
      },
    },
    effect(setup) {
      return setup()
    },
  }
  apply(ctx)
  const signal = new AbortController().signal
  const value = await registered.execute(
    { path: video, start_seconds: 0, end_seconds: 1, modalities: ['audio'] },
    {
      signal,
      agent: {
        session: {
          cwd: directory,
          requestContext: () => ({ provider: 'chatgpt-api', model: 'gpt-6.3-astra' }),
        },
      },
    },
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0].provider, 'chatgpt-api')
  assert.equal(calls[0].model, 'gpt-6.3-astra')
  assert.equal(calls[0].signal, signal)
  assert.equal(value.audio.delivery.effective_mode, 'native')
  assert.equal(value.audio.delivery.audio_input_supported, true)
  assert.equal(value.audio.delivery.transport, 'dsh-audio-block')
})

test('range limits reject oversized frame and audio requests with a readable reason', () => {
  const metadata = {
    duration_seconds: 400,
    width: 1920,
    height: 1080,
    source_fps: 30,
    has_audio: true,
  }
  assert.throws(
    () => normalizeVideoRead({ start_seconds: 0, end_seconds: 20, fps: 4 }, metadata),
    error => error instanceof VideoReadRefusal
      && error.message.includes(String(VIDEO_READ_LIMITS.maxFrames)),
  )
  assert.throws(
    () => normalizeVideoRead({ start_seconds: 0, end_seconds: 301, modalities: ['audio'] }, metadata),
    error => error instanceof VideoReadRefusal
      && error.message.includes(String(VIDEO_READ_LIMITS.maxAudioSeconds)),
  )
})

test('a missing path fails before attempting to decode', async () => {
  const tool = createReadVideoTool(attachments())
  await assert.rejects(
    () => tool.execute(
      { path: join(directory, 'missing.mp4') },
      { signal: new AbortController().signal },
    ),
    error => error.code === 'VIDEO_READ_NOT_FOUND',
  )
})

test('pi-ai bridge requires the verified provider, model, protocol and base URL', () => {
  let descriptor = {
    api: 'openai-responses',
    baseUrl: 'https://e-flowcode.cc/v1',
  }
  const adapter = {
    current: () => ({ models: { getModel: () => descriptor } }),
    streamWithSnapshot: async function* () {},
  }
  const ctx = {
    on() {
      return () => {}
    },
    get(name) {
      if (name !== 'llm') return undefined
      return {
        registration(provider) {
          return provider === 'efgpt-free' ? { adapter } : undefined
        },
      }
    },
  }
  const bridge = createPiAiAudioBridge(ctx)
  assert.equal(bridge.supports('efgpt-free', 'gpt-6.3-astra'), true)
  assert.equal(bridge.supports('efgpt-free', 'gpt-6.2-sol'), false)
  assert.equal(bridge.supports('other-provider', 'gpt-6.3-astra'), false)
  descriptor = { ...descriptor, api: 'openai-completions' }
  assert.equal(bridge.supports('efgpt-free', 'gpt-6.3-astra'), false)
  descriptor = { ...descriptor, api: 'openai-responses', baseUrl: 'https://example.invalid/v1' }
  assert.equal(bridge.supports('efgpt-free', 'gpt-6.3-astra'), false)
  descriptor = {
    api: 'openai-responses',
    baseUrl: 'https://e-flowcode.cc/v1',
    input: ['text', 'image', 'audio'],
  }
  assert.equal(bridge.supports('efgpt-free', 'gpt-6.3-astra'), false)
})

test('pi-ai bridge moves tool audio into a user placeholder and replaces it in the Responses payload', async () => {
  const audio = { attachmentId: 'audio-1', mediaType: 'audio/wav', bytes: 4 }
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'watch this' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'reading' }] },
    {
      role: 'tool',
      toolCallId: 'call-1',
      content: [
        { type: 'text', text: 'audio_read result' },
        { type: 'audio', attachment: audio },
        { type: 'file', attachment: { attachmentId: 'wav-file', name: 'video.wav', bytes: 4 } },
      ],
    },
    { role: 'tool', toolCallId: 'call-2', content: [{ type: 'text', text: 'other tool result' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
  ]
  const loaded = []
  const prepared = await prepareAudioMessages(messages, async block => {
    loaded.push(block.attachment.attachmentId)
    return 'data:audio/wav;base64,AA=='
  }, { prefix: '__bridge_test_' })
  assert.equal(prepared.changed, true)
  assert.deepEqual(loaded, ['audio-1'])
  assert.equal(prepared.messages.length, messages.length + 1)
  assert.equal(prepared.messages.some(message =>
    message.content?.some?.(block => block.type === 'audio')), false)
  assert.equal(prepared.messages.find(message => message.role === 'tool' && message.toolCallId === 'call-1')
    .content.some(block => block.type === 'file'), true)
  const synthetic = prepared.messages.find(message =>
    message.role === 'user' && message.content.some(block => block.text === 'Audio returned by read_video:'))
  assert.deepEqual([...prepared.tokens.keys()], ['__bridge_test_0__'])
  assert.deepEqual(synthetic.content.slice(1), [{ type: 'text', text: '__bridge_test_0__' }])
  assert.equal(prepared.messages.indexOf(synthetic), 4)

  const payload = {
    input: [
      { role: 'user', content: [{ type: 'input_text', text: 'watch this' }] },
      {
        role: 'user',
        content: [
          { type: 'input_text', text: 'Audio returned by read_video:' },
          { type: 'input_text', text: '__bridge_test_0__' },
        ],
      },
    ],
  }
  const replaced = replaceAudioTokens(payload, prepared.tokens, prepared.prefix)
  assert.deepEqual(replaced.input[1].content, [
    { type: 'input_text', text: 'Audio returned by read_video:' },
    { type: 'input_audio', audio_url: 'data:audio/wav;base64,AA==' },
  ])
  assert.deepEqual(payload.input[1].content[1], { type: 'input_text', text: '__bridge_test_0__' })
  assert.throws(
    () => replaceAudioTokens({
      input: [{ role: 'user', content: [{ type: 'input_text', text: '__bridge_test_0__ __bridge_test_0__' }] }],
    }, prepared.tokens, prepared.prefix),
    /duplicate audio placeholder/,
  )
})

test('the plugin accepts a verified pi-ai route when resolveModelInfo lacks audio', async () => {
  let registered
  const adapter = {
    current: () => ({
      models: {
        getModel: (provider, model) => provider === 'efgpt-free' && model === 'gpt-6.3-astra'
          ? { api: 'openai-responses', baseUrl: 'https://e-flowcode.cc/v1' }
          : undefined,
      },
    }),
    streamWithSnapshot: async function* () {},
  }
  const ctx = {
    attachments: attachments(),
    get(name) {
      if (name === 'llm') {
        return {
          async resolveModelInfo(provider, model) {
            return { provider, model, inputModalities: ['text', 'image'] }
          },
          registration(provider) {
            return provider === 'efgpt-free' ? { adapter } : undefined
          },
        }
      }
      if (name === 'workingDirectory') return { get: session => session.cwd }
      return undefined
    },
    on() {
      return () => {}
    },
    tools: {
      register(tool) {
        registered = tool
        return () => {}
      },
    },
    effect(setup) {
      return setup()
    },
  }
  apply(ctx)
  const value = await registered.execute(
    { path: video, start_seconds: 0, end_seconds: 1, modalities: ['audio'] },
    {
      signal: new AbortController().signal,
      agent: {
        session: {
          cwd: directory,
          requestContext: () => ({ provider: 'efgpt-free', model: 'gpt-6.3-astra' }),
        },
      },
    },
  )
  assert.equal(value.audio.delivery.audio_input_supported, true)
  assert.equal(value.audio.delivery.transport, 'pi-ai-audio-bridge')
  assert.equal(value.audio.delivery.effective_mode, 'native')
})
