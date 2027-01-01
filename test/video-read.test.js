import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'
import { createReadVideoTool, READ_VIDEO_SUMMARY_PREFIX } from '../video-tool.js'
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

test('unsupported native audio and invalid audio options fail explicitly instead of pretending to hear', async () => {
  const tool = createReadVideoTool(attachments())
  const metadata = (await tool.execute(
    { path: video, metadata_only: true },
    { signal: new AbortController().signal },
  )).metadata
  assert.throws(
    () => normalizeVideoRead({ modalities: ['audio'], audio: { mode: 'native' } }, metadata),
    error => error instanceof VideoReadRefusal && error.message.includes('native'),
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
