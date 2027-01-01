/**
 * Local video reads used by the standalone read_video tool. Extracted and
 * adapted from @eddyskywalker/dsh-chatgpt-subscription's local video reader.
 * It probes a video and returns sampled frames plus a mono WAV soundtrack.
 */

import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * Bounds one read so a single call cannot flood the request: the official
 * guidance is to answer an oversized read with a short explanation instead.
 */
export const VIDEO_READ_LIMITS = {
  maxFrames: 64,
  maxFps: 8,
  defaultFps: 1,
  defaultEdge: 768,
  maxEdge: 2048,
  maxAudioSeconds: 300,
  defaultSpanSeconds: 10,
  timeoutMs: 120_000,
  maxOutputBytes: 96 * 1024 * 1024,
}

/** Raised for a read the model can fix (range, rate, size); the text goes back to it. */
export class VideoReadRefusal extends Error {}

let located

function bundledFfmpegTools() {
  try {
    const require = createRequire(import.meta.url)
    const ffmpegDir = dirname(require.resolve('@ffmpeg-installer/win32-x64/package.json'))
    const ffprobeDir = dirname(require.resolve('@ffprobe-installer/win32-x64/package.json'))
    return { ffmpeg: join(ffmpegDir, 'ffmpeg.exe'), ffprobe: join(ffprobeDir, 'ffprobe.exe') }
  } catch {}
  return undefined
}

async function commandWorks(command) {
  try {
    await run(command, ['-hide_banner', '-version'], { timeoutMs: 10_000, maxBytes: 1024 * 1024 })
    return true
  } catch {
    return false
  }
}

/**
 * Find ffmpeg and ffprobe once per process. Explicit DSH_FFMPEG / DSH_FFPROBE
 * paths win, then PATH, then the optional Windows x64 installer packages.
 */
export function locateFfmpeg(env = process.env) {
  located ??= (async () => {
    const bundled = bundledFfmpegTools()
    const ffmpegCandidates = [...new Set([env.DSH_FFMPEG, 'ffmpeg', bundled?.ffmpeg].filter(Boolean))]
    const ffprobeCandidates = [...new Set([env.DSH_FFPROBE, 'ffprobe', bundled?.ffprobe].filter(Boolean))]
    let ffmpeg
    for (const candidate of ffmpegCandidates) if (await commandWorks(candidate)) { ffmpeg = candidate; break }
    if (ffmpeg === undefined) return undefined
    let ffprobe
    for (const candidate of ffprobeCandidates) if (await commandWorks(candidate)) { ffprobe = candidate; break }
    return ffprobe === undefined ? undefined : { ffmpeg, ffprobe }
  })()
  return located
}

/** Test seam: forget the cached lookup. */
export function resetFfmpegLookup() {
  located = undefined
}

function run(command        , args                   , options            )                  {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted === true) {
      reject(options.signal.reason ?? new DOMException('Aborted', 'AbortError'))
      return
    }
    const child = spawn(command, [...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const chunks           = []
    let size = 0
    let stderr = ''
    let settled = false
    const finish = (error         , value         )       => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      if (error !== undefined) reject(error)
      else resolve(value )
    }
    const onAbort = ()       => {
      child.kill('SIGKILL')
      finish(options.signal?.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(new Error(`${command} did not finish within ${options.timeoutMs} ms`))
    }, options.timeoutMs)
    options.signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', (chunk        ) => {
      size += chunk.byteLength
      if (size > options.maxBytes) {
        child.kill('SIGKILL')
        finish(new VideoReadRefusal('The read produced more data than one call may return; ask for a shorter range, a lower fps or smaller frames.'))
        return
      }
      chunks.push(chunk)
    })
    child.stderr.on('data', (chunk        ) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-2000)
    })
    child.on('error', (error) => finish(error))
    child.on('close', (code) => {
      if (code === 0) finish(undefined, Buffer.concat(chunks))
      else finish(new Error(`${command} exited with ${code}: ${stderr.trim().split('\n').at(-1) ?? ''}`))
    })
  })
}

export function runMediaCommand(command        , args                   , options            )                  {
  return run(command, args, options)
}

function parseRate(value         )                     {
  if (typeof value !== 'string') return undefined
  const [numerator, denominator] = value.split('/').map(Number)
  if (numerator === undefined || !Number.isFinite(numerator)) return undefined
  const rate = denominator === undefined ? numerator : numerator / denominator
  return Number.isFinite(rate) && rate > 0 ? rate : undefined
}

function finiteNumber(value         )                     {
  const number = typeof value === 'string' ? Number(value) : value
  return typeof number === 'number' && Number.isFinite(number) && number > 0 ? number : undefined
}

function optionalNumber(value) {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return typeof number === 'number' && Number.isFinite(number) ? number : null
}

function roundedSeconds(value) {
  const number = optionalNumber(value)
  return number === null ? null : Math.round(number * 1000) / 1000
}

function rotationOf(video) {
  const direct = optionalNumber(video.tags?.rotate)
  if (direct !== null) return direct
  if (!Array.isArray(video.side_data_list)) return null
  return optionalNumber(video.side_data_list.find(item => optionalNumber(item?.rotation) !== null)?.rotation)
}

export async function probeVideo(tools, path, signal) {
  const output = await run(tools.ffprobe, [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-show_chapters', path,
  ], { signal, timeoutMs: 30_000, maxBytes: 4 * 1024 * 1024 })
  const parsed = JSON.parse(output.toString('utf8'))
  const streams = Array.isArray(parsed.streams) ? parsed.streams : []
  const format = parsed.format ?? {}
  // Cover art in an audio file is a video stream too; it is not a video.
  const video = streams.find((stream) => stream.codec_type === 'video'
    && stream.disposition?.attached_pic !== 1)
  if (video === undefined) throw new VideoReadRefusal('The file has no video stream.')
  const duration = finiteNumber(format.duration) ?? finiteNumber(video.duration)
  if (duration === undefined) throw new VideoReadRefusal('The video does not state its duration.')
  const audioStreams = streams.filter(stream => stream.codec_type === 'audio')
  const audio_tracks = audioStreams.map((stream, track) => ({
    track,
    stream_index: streams.indexOf(stream),
    codec: stream.codec_name ?? null,
    profile: stream.profile ?? null,
    sample_rate: optionalNumber(stream.sample_rate),
    channels: optionalNumber(stream.channels),
    channel_layout: stream.channel_layout ?? null,
    bit_rate: optionalNumber(stream.bit_rate),
    language: stream.tags?.language ?? null,
    is_default: stream.disposition?.default === 1 || stream.disposition?.default === true,
    duration_seconds: roundedSeconds(stream.duration),
    start_time: optionalNumber(stream.start_time),
  }))
  const subtitle_tracks = streams.filter(stream => stream.codec_type === 'subtitle').map(stream => ({
    stream_index: streams.indexOf(stream),
    codec: stream.codec_name ?? null,
    language: stream.tags?.language ?? null,
    title: stream.tags?.title ?? null,
    is_default: stream.disposition?.default === 1 || stream.disposition?.default === true,
  }))
  const chapters = Array.isArray(parsed.chapters) ? parsed.chapters.map(chapter => ({
    start_time: optionalNumber(chapter.start_time),
    end_time: optionalNumber(chapter.end_time),
    title: chapter.tags?.title ?? null,
  })) : []
  const frameCount = optionalNumber(video.nb_frames)
  return {
    duration_seconds: Math.round(duration * 1000) / 1000,
    width: Number(video.width) || 0,
    height: Number(video.height) || 0,
    source_fps: Math.round((parseRate(video.avg_frame_rate) ?? parseRate(video.r_frame_rate) ?? 0) * 1000) / 1000,
    has_audio: audio_tracks.length > 0,
    file_size: optionalNumber(format.size),
    container: typeof format.format_name === 'string' ? format.format_name : null,
    bit_rate: optionalNumber(format.bit_rate),
    start_time: optionalNumber(format.start_time),
    video: {
      codec: video.codec_name ?? null,
      profile: video.profile ?? null,
      pixel_format: video.pix_fmt ?? null,
      color_space: video.color_space ?? null,
      color_transfer: video.color_transfer ?? null,
      color_primaries: video.color_primaries ?? null,
      avg_frame_rate: video.avg_frame_rate ?? null,
      real_frame_rate: video.r_frame_rate ?? null,
      time_base: video.time_base ?? null,
      bit_rate: optionalNumber(video.bit_rate),
      frame_count: frameCount !== null && frameCount >= 0 ? Math.round(frameCount) : null,
      rotation: rotationOf(video),
    },
    audio_tracks,
    subtitle_tracks,
    chapters,
  }
}

function positiveInteger(value         , max        )                     {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const rounded = Math.round(value)
  return rounded > 0 ? Math.min(rounded, max) : undefined
}

/** Preset output formats for the optional audio attachment. */
export const AUDIO_QUALITY_SPECS = Object.freeze({
  speech: Object.freeze({ sample_rate: 16000, channels: 1 }),
  balanced: Object.freeze({ sample_rate: 24000, channels: 1 }),
})

function normalizeAudioOptions(raw, metadata) {
  const options = raw === undefined ? {} : raw
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new VideoReadRefusal('audio must be an object.')
  }
  const mode = options.mode ?? 'auto'
  if (mode !== 'auto' && mode !== 'attachment') {
    if (mode === 'native') {
      throw new VideoReadRefusal('audio.mode "native" is unavailable in the standalone DSH tool. Use "auto" or "attachment"; no native audio was delivered.')
    }
    throw new VideoReadRefusal('audio.mode must be "auto" or "attachment".')
  }
  const quality = options.quality ?? 'balanced'
  if (quality !== 'original' && !Object.hasOwn(AUDIO_QUALITY_SPECS, quality)) {
    throw new VideoReadRefusal(`Unsupported audio.quality "${quality}". Use "balanced", "speech" or "original".`)
  }
  const tracks = Array.isArray(metadata.audio_tracks) ? metadata.audio_tracks : []
  const track = options.track ?? 0
  if (!Number.isInteger(track) || track < 0) {
    throw new VideoReadRefusal('audio.track must be a zero-based audio track index.')
  }
  if (tracks.length > 0) {
    if (track >= tracks.length) {
      throw new VideoReadRefusal(`audio.track ${track} does not exist; this video has ${tracks.length} audio track(s).`)
    }
  } else if (track !== 0) {
    throw new VideoReadRefusal(`audio.track ${track} does not exist; this video has no indexed audio tracks.`)
  }
  const source = tracks[track]
  const preset = quality === 'original' ? undefined : AUDIO_QUALITY_SPECS[quality]
  let sampleRate = options.sample_rate ?? (preset ? preset.sample_rate : source?.sample_rate)
  let channels = options.channels ?? (preset ? preset.channels : source?.channels)
  if (sampleRate == null) {
    if (quality === 'original' && metadata.has_audio !== false) {
      throw new VideoReadRefusal('audio.quality "original" needs source sample-rate metadata, which this video did not provide.')
    }
    sampleRate = 24000
  }
  if (channels == null) {
    if (quality === 'original' && metadata.has_audio !== false) {
      throw new VideoReadRefusal('audio.quality "original" needs source channel metadata, which this video did not provide.')
    }
    channels = 1
  }
  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000) {
    throw new VideoReadRefusal('audio.sample_rate must be an integer between 8000 and 192000 Hz.')
  }
  if (!Number.isInteger(channels) || channels < 1 || channels > 8) {
    throw new VideoReadRefusal('audio.channels must be an integer between 1 and 8.')
  }
  return {
    mode,
    quality,
    track,
    ...(source?.stream_index !== undefined ? { stream_index: source.stream_index } : {}),
    sample_rate: sampleRate,
    channels,
  }
}

/**
 * Fill defaults and clamp to the source. A read that is too large is refused with
 * the reason, as the official client guidance asks, rather than silently trimmed.
 */
export function normalizeVideoRead(
  raw

   ,
  metadata               ,
)                   {
  const start = Math.max(0, Number.isFinite(raw.start_seconds) ? raw.start_seconds  : 0)
  if (start >= metadata.duration_seconds) {
    throw new VideoReadRefusal(`start_seconds ${start} is at or past the end of the video (${metadata.duration_seconds} s).`)
  }
  const requestedEnd = Number.isFinite(raw.end_seconds) ? raw.end_seconds  : start + VIDEO_READ_LIMITS.defaultSpanSeconds
  const end = Math.min(metadata.duration_seconds, requestedEnd)
  if (!(end > start)) throw new VideoReadRefusal('end_seconds must be greater than start_seconds.')
  const modalities = (raw.modalities ?? ['frames']).filter((value)                         => value === 'frames' || value === 'audio')
  if (modalities.length === 0) throw new VideoReadRefusal('modalities must name frames, audio or both.')
  if (raw.audio !== undefined && !modalities.includes('audio')) {
    throw new VideoReadRefusal('audio options were provided but modalities does not include "audio".')
  }
  const audio = modalities.includes('audio') ? normalizeAudioOptions(raw.audio, metadata) : undefined
  const fps = raw.fps !== undefined && Number.isFinite(raw.fps) && raw.fps > 0 ? raw.fps : VIDEO_READ_LIMITS.defaultFps
  if (fps > VIDEO_READ_LIMITS.maxFps) throw new VideoReadRefusal(`fps may be at most ${VIDEO_READ_LIMITS.maxFps}.`)
  if (modalities.includes('frames')) {
    const frames = Math.ceil((end - start) * fps - 1e-9)
    if (frames > VIDEO_READ_LIMITS.maxFrames) {
      throw new VideoReadRefusal(`That range at ${fps} fps is ${frames} frames; one read returns at most ${VIDEO_READ_LIMITS.maxFrames}. Ask for a shorter range or a lower fps.`)
    }
  }
  if (modalities.includes('audio') && end - start > VIDEO_READ_LIMITS.maxAudioSeconds) {
    throw new VideoReadRefusal(`One read returns at most ${VIDEO_READ_LIMITS.maxAudioSeconds} s of audio; ask for a shorter range.`)
  }
  const width = positiveInteger(raw.width, VIDEO_READ_LIMITS.maxEdge)
  const height = positiveInteger(raw.height, VIDEO_READ_LIMITS.maxEdge)
  let crop
  if (raw.crop !== undefined) {
    const x = Math.max(0, Math.round(raw.crop.x ?? 0))
    const y = Math.max(0, Math.round(raw.crop.y ?? 0))
    const cropWidth = positiveInteger(raw.crop.width, metadata.width - x)
    const cropHeight = positiveInteger(raw.crop.height, metadata.height - y)
    if (cropWidth === undefined || cropHeight === undefined) throw new VideoReadRefusal('crop must lie inside the source frame.')
    crop = { x, y, width: cropWidth, height: cropHeight }
  }
  return {
    start_seconds: start,
    end_seconds: end,
    modalities,
    fps,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(crop !== undefined ? { crop } : {}),
    ...(audio !== undefined ? { audio } : {}),
  }
}

function seconds(value        )         {
  return value.toFixed(3)
}

function scaleFilter(request                  )         {
  if (request.width !== undefined && request.height !== undefined) return `scale=${request.width}:${request.height}`
  if (request.width !== undefined) return `scale=${request.width}:-2`
  if (request.height !== undefined) return `scale=-2:${request.height}`
  const edge = VIDEO_READ_LIMITS.defaultEdge
  return `scale=w='min(${edge},iw)':h='min(${edge},ih)':force_original_aspect_ratio=decrease`
}

/**
 * Walk a standard single-RIFF WAV by its chunk headers. This deliberately does
 * not assume a 44-byte header: FFmpeg's WAV output can contain LIST/JUNK and
 * other chunks before the single PCM data chunk.
 */
export function inspectRiffWav(bytes) {
  const data = Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (data.length < 12 || data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('The audio output is not a RIFF/WAVE file.')
  }
  const riffSize = data.readUInt32LE(4)
  if (riffSize === 0xFFFFFFFF || riffSize !== data.length - 8) {
    throw new Error(`The WAV RIFF length is invalid (${riffSize} for ${data.length} bytes).`)
  }
  let offset = 12
  let fmt
  let dataChunk
  const chunks = []
  while (offset < data.length) {
    if (offset + 8 > data.length) throw new Error('The WAV ends inside a chunk header.')
    const id = data.toString('ascii', offset, offset + 4)
    const size = data.readUInt32LE(offset + 4)
    const start = offset + 8
    const end = start + size
    if (end > data.length) throw new Error(`The WAV ${id} chunk exceeds the file.`)
    chunks.push({ id, size })
    if (id === 'fmt ') {
      if (size < 16) throw new Error('The WAV fmt chunk is too short.')
      fmt = {
        audioFormat: data.readUInt16LE(start),
        channels: data.readUInt16LE(start + 2),
        sampleRate: data.readUInt32LE(start + 4),
        byteRate: data.readUInt32LE(start + 8),
        blockAlign: data.readUInt16LE(start + 12),
        bitsPerSample: data.readUInt16LE(start + 14),
      }
    }
    if (id === 'data') {
      if (dataChunk !== undefined) throw new Error('The WAV has more than one data chunk.')
      dataChunk = { offset: start, size }
    }
    offset = end + (size & 1)
    if (offset > data.length) throw new Error('The WAV is missing a required chunk padding byte.')
  }
  if (fmt === undefined) throw new Error('The WAV has no fmt chunk.')
  if (dataChunk === undefined) throw new Error('The WAV has no data chunk.')
  if (fmt.channels === 0 || fmt.sampleRate === 0 || fmt.blockAlign === 0) throw new Error('The WAV format is invalid.')
  return {
    riffSize,
    chunks,
    format: fmt,
    data: dataChunk,
    frames: Math.floor(dataChunk.size / fmt.blockAlign),
    hasPartialFrame: dataChunk.size % fmt.blockAlign !== 0,
  }
}

/** Sample frames at `fps` from `start_seconds` (before `end_seconds`) and cut the soundtrack for the same range. */
export async function readVideoSegment(
  tools             ,
  path        ,
  request                  ,
  metadata               ,
  signal              ,
)                           {
  const span = request.end_seconds - request.start_seconds
  const frames                                                    = []
  if (request.modalities.includes('frames')) {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-video-read-'))
    try {
      const filters = [
        ...(request.crop !== undefined ? [`crop=${request.crop.width}:${request.crop.height}:${request.crop.x}:${request.crop.y}`] : []),
        `fps=${request.fps}`,
        scaleFilter(request),
      ]
      await run(tools.ffmpeg, [
        '-v', 'error', '-nostdin',
        '-ss', seconds(request.start_seconds), '-t', seconds(span), '-i', path,
        '-an', '-vf', filters.join(','),
        '-frames:v', String(VIDEO_READ_LIMITS.maxFrames),
        '-q:v', '4',
        join(directory, 'frame-%05d.jpg'),
      ], { signal, timeoutMs: VIDEO_READ_LIMITS.timeoutMs, maxBytes: 1024 * 1024 })
      const names = (await readdir(directory)).filter((name) => name.endsWith('.jpg')).sort()
      let total = 0
      for (const [index, name] of names.entries()) {
        const timestamp = Math.round((request.start_seconds + index / request.fps) * 1000) / 1000
        if (timestamp >= request.end_seconds) break
        const data = await readFile(join(directory, name))
        total += data.byteLength
        if (total > VIDEO_READ_LIMITS.maxOutputBytes) {
          throw new VideoReadRefusal('The frames are larger than one call may return; ask for a shorter range, a lower fps or smaller frames.')
        }
        frames.push({ timestamp_seconds: timestamp, data: new Uint8Array(data) })
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }
  let audio
  if (request.modalities.includes('audio') && metadata.has_audio) {
    const audioOptions = request.audio ?? { quality: 'balanced', track: 0, sample_rate: 24000, channels: 1 }
    // A pipe is not seekable, so FFmpeg leaves the RIFF and data sizes as
    // 0xFFFFFFFF. Write a seekable temporary WAV, let FFmpeg finalize its
    // chunks and close cleanly, then publish the verified bytes.
    const directory = await mkdtemp(join(tmpdir(), 'dsh-video-read-audio-'))
    try {
      const output = join(directory, 'audio.wav')
      await run(tools.ffmpeg, [
        '-v', 'error', '-nostdin',
        '-ss', seconds(request.start_seconds), '-t', seconds(span), '-i', path,
        ...(audioOptions.stream_index !== undefined ? ['-map', `0:${audioOptions.stream_index}`] : []),
        '-vn', '-ac', String(audioOptions.channels), '-ar', String(audioOptions.sample_rate),
        '-c:a', 'pcm_s16le', '-f', 'wav', output,
      ], { signal, timeoutMs: VIDEO_READ_LIMITS.timeoutMs, maxBytes: 1024 * 1024 })
      const data = await readFile(output)
      if (data.byteLength > VIDEO_READ_LIMITS.maxOutputBytes) {
        throw new VideoReadRefusal('The audio is larger than one call may return; ask for a shorter range.')
      }
      const layout = inspectRiffWav(data)
      if (layout.format.audioFormat === 1 && layout.frames > 0) {
        audio = {
          start_seconds: request.start_seconds,
          end_seconds: request.end_seconds,
          data: new Uint8Array(data),
          format: layout.format,
          frames: layout.frames,
        }
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }
  return { frames, ...(audio !== undefined ? { audio } : {}) }
}
