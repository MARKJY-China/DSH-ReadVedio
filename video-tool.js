/**
 * The standalone read_video tool. This is a generic DSH function-calling tool,
 * not the Responses API's client-executed video_read protocol. The reader
 * implementation is adapted from @eddyskywalker/dsh-chatgpt-subscription.
 */

import { stat } from 'node:fs/promises'
import {
  VIDEO_READ_LIMITS,
  VideoReadRefusal,
  locateFfmpeg,
  normalizeVideoRead,
  probeVideo,
  readVideoSegment,
} from './video-read.js'

export const READ_VIDEO_TOOL_NAME = 'read_video'
export const READ_VIDEO_SUMMARY_PREFIX = 'read_video result: '
export const AUDIO_READ_BRIDGE_PREFIX = 'audio_read result: '
export const NATIVE_AUDIO_MEDIA_TYPE = 'audio/wav'

/**
 * The subscription plugin's native audio path accepts one inline data URL up
 * to 50 MiB, with the data-URL prefix included. Use the same conservative raw
 * WAV bound so read_video never hands the adapter audio it would mark
 * unavailable. The extra comment-only text below is a handoff marker that the
 * plugin's chatgpt-api adapter recognises for tool-produced audio.
 */
export const MAX_NATIVE_WAV_BYTES = Math.floor(
  (50 * 1024 * 1024 - `data:${NATIVE_AUDIO_MEDIA_TYPE};base64,`.length) / 4,
) * 3

export class ReadVideoError extends Error {
  constructor(message, code) {
    super(message)
    this.name = 'ReadVideoError'
    this.code = code
  }
}

function record(value) {
  return typeof value === 'object' && value !== null ? value : undefined
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function frameSummary(value) {
  const v = record(value) ?? {}
  const frames = Array.isArray(v.frames) ? v.frames : []
  const audio = record(v.audio)
  const audioFile = record(audio?.file)
  if (v.metadata !== undefined) {
    return { path: v.path, metadata: v.metadata, ...(v.note !== undefined ? { note: v.note } : {}) }
  }
  return {
    path: v.path,
    start_seconds: v.start_seconds,
    end_seconds: v.end_seconds,
    fps: v.fps,
    frame_timestamps: frames.map(frame => record(frame)?.timestamp_seconds),
    audio: audio === undefined ? null : {
      start_seconds: audio.start_seconds,
      end_seconds: audio.end_seconds,
      file: audioFile?.name,
      bytes: audioFile?.bytes,
      quality: audio.quality,
      track: audio.track,
      stream_index: audio.stream_index,
      format: audio.format,
      source: audio.source,
      conversions: audio.conversions,
      delivery: audio.delivery,
    },
    ...(v.note !== undefined ? { note: v.note } : {}),
  }
}

function renderOutput(value) {
  const v = record(value) ?? {}
  const blocks = [{
    type: 'text',
    text: READ_VIDEO_SUMMARY_PREFIX + JSON.stringify(frameSummary(v)),
  }]
  for (const frame of Array.isArray(v.frames) ? v.frames : []) {
    const image = record(record(frame)?.image)
    if (image !== undefined) blocks.push({ type: 'image', attachment: image })
  }
  const audio = record(v.audio)
  const audioFile = record(audio?.file)
  const nativeAttachment = record(audio?.native_attachment)
  if (record(audio?.delivery)?.effective_mode === 'native' && nativeAttachment !== undefined) {
    // The subscription plugin's chatgpt-api projection moves audio blocks out
    // of a tool result only when that result looks like an audio_read result.
    // This marker preserves the normal read_video summary while allowing the
    // adapter to move the audio block into a user message and serialize it as
    // input_audio. It also carries the duration used by its request budget.
    blocks.push({
      type: 'text',
      text: AUDIO_READ_BRIDGE_PREFIX + JSON.stringify({
        source: 'read_video',
        start_seconds: v.start_seconds,
        end_seconds: v.end_seconds,
      }),
    })
    blocks.push({ type: 'audio', attachment: nativeAttachment })
  }
  if (audioFile !== undefined) blocks.push({ type: 'file', attachment: audioFile })
  return blocks
}

function toolError(error) {
  if (error instanceof ReadVideoError) return error
  if (error instanceof VideoReadRefusal) return new ReadVideoError(error.message, 'VIDEO_READ_REFUSED')
  return undefined
}

function audioDelivery(requestedMode, capability, audioBytes, maxNativeBytes) {
  const supported = capability?.audio_input_supported
  const route = {
    ...(typeof capability?.provider === 'string' ? { provider: capability.provider } : {}),
    ...(typeof capability?.model === 'string' ? { model: capability.model } : {}),
  }
  const base = {
    requested_mode: requestedMode,
    audio_input_supported: typeof supported === 'boolean' ? supported : null,
    ...(typeof capability?.transport === 'string' ? { transport: capability.transport } : {}),
    ...route,
  }
  if (requestedMode === 'attachment') {
    return {
      effectiveMode: 'attachment',
      delivery: {
        ...base,
        effective_mode: 'attachment',
        delivery_status: 'attachment_only',
        fallback_reason: null,
      },
    }
  }
  if (supported === true) {
    if (audioBytes <= maxNativeBytes) {
      return {
        effectiveMode: 'native',
        delivery: {
          ...base,
          effective_mode: 'native',
          delivery_status: 'native_audio_block_returned',
          fallback_reason: null,
        },
      }
    }
    if (requestedMode === 'native') {
      throw new ReadVideoError(
        `The WAV is ${audioBytes} bytes, over the ${maxNativeBytes}-byte native inline limit. `
        + 'Request a shorter range or use quality "balanced"/"speech", or use audio.mode "auto" to fall back to a file.',
        'VIDEO_READ_AUDIO_TOO_LARGE',
      )
    }
    return {
      effectiveMode: 'attachment',
      delivery: {
        ...base,
        effective_mode: 'attachment',
        delivery_status: 'attachment_only',
        fallback_reason: 'audio_exceeds_native_inline_limit',
      },
    }
  }
  if (requestedMode === 'native') {
    const where = route.provider !== undefined && route.model !== undefined
      ? ` (${route.provider}/${route.model})`
      : ''
    if (supported === false) {
      throw new ReadVideoError(
        `Native audio was requested, but this model${where} does not advertise audio input. `
        + 'Use audio.mode "auto" or "attachment" to receive the WAV as a file.',
        'VIDEO_READ_AUDIO_NATIVE_UNSUPPORTED',
      )
    }
    throw new ReadVideoError(
      `Native audio was requested, but this tool could not verify audio-input support${where}. `
      + 'Use audio.mode "auto" or "attachment" for an explicit attachment fallback.',
      'VIDEO_READ_AUDIO_NATIVE_UNVERIFIED',
    )
  }
  return {
    effectiveMode: 'attachment',
    delivery: {
      ...base,
      effective_mode: 'attachment',
      delivery_status: 'attachment_only',
      fallback_reason: typeof capability?.reason === 'string' && capability.reason !== ''
        ? capability.reason
        : 'audio_input_capability_unknown',
    },
  }
}

export function createReadVideoTool(files, options = {}) {
  const resolvePath = options.resolvePath ?? (value => value)
  const resolveAudioCapability = options.resolveAudioCapability
    ?? (async () => ({ audio_input_supported: null, reason: 'audio_input_capability_unknown' }))
  const maxNativeAudioBytes = options.maxNativeAudioBytes ?? MAX_NATIVE_WAV_BYTES

  return {
    name: READ_VIDEO_TOOL_NAME,
    description: 'Inspect a local video. First call with metadata_only=true to learn duration_seconds, width, height, '
      + 'source_fps, has_audio and available audio_tracks. Then read a time range: frames are sampled at fps from '
      + 'start_seconds up to (not including) end_seconds and returned as images in chronological order. Add "audio" '
      + 'to modalities to return the soundtrack. When the active model advertises audio input, the audio is '
      + 'delivered natively (input_audio); otherwise it falls back to a WAV file attachment. Use audio.mode to '
      + 'require native delivery or force attachment. See the audio options for quality and track selection. '
      + 'Skim long videos at a low fps, then revisit short ranges '
      + `at a higher fps or with a crop for detail. One call returns at most ${VIDEO_READ_LIMITS.maxFrames} frames and `
      + `${VIDEO_READ_LIMITS.maxAudioSeconds} s of audio.`,
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Path to a local video file. Absolute paths and paths relative to the current session working directory are accepted; a path shown for a DSH file reference can be used directly.',
        },
        metadata_only: {
          type: 'boolean',
          description: 'Return only video metadata, including stream details, audio tracks, subtitles and chapters when present.',
        },
        start_seconds: { type: 'number', description: 'Start of the range in seconds from the beginning. Default 0.' },
        end_seconds: {
          type: 'number',
          description: `End of the range (exclusive). Default ${VIDEO_READ_LIMITS.defaultSpanSeconds} s after the start, clamped to the video.`,
        },
        modalities: {
          type: 'array',
          items: { type: 'string', enum: ['frames', 'audio'] },
          description: 'What to return for the range. Default ["frames"].',
        },
        fps: { type: 'number', description: `Frames per second to sample, up to ${VIDEO_READ_LIMITS.maxFps}. Default ${VIDEO_READ_LIMITS.defaultFps}.` },
        width: { type: 'integer', description: `Frame width in pixels; omitted frames fit ${VIDEO_READ_LIMITS.defaultEdge} px on the long edge.` },
        height: { type: 'integer', description: 'Frame height in pixels.' },
        crop: {
          type: 'object',
          additionalProperties: false,
          description: 'A region of the source frame, in source pixels from the top left, applied before resizing.',
          properties: {
            x: { type: 'integer' },
            y: { type: 'integer' },
            width: { type: 'integer' },
            height: { type: 'integer' },
          },
        },
        audio: {
          type: 'object',
          additionalProperties: false,
          description: 'Options when modalities includes "audio". Defaults: mode "auto", quality "balanced" (24 kHz mono), track 0. "auto" delivers native audio when the current model advertises audio input and the WAV fits the inline limit; otherwise it reports why it falls back to a WAV attachment. "native" requires native delivery and fails if unavailable; "attachment" always returns a file. "original" keeps the source track sample rate and channel count; "speech" is 16 kHz mono. Explicit sample_rate/channels override the preset. track is a zero-based audio track index, not the container stream index.',
          properties: {
            mode: { type: 'string', enum: ['auto', 'native', 'attachment'] },
            quality: { type: 'string', enum: ['balanced', 'speech', 'original'] },
            track: { type: 'integer', description: 'Zero-based audio track index. Use metadata audio_tracks[].track; the container stream index is reported separately.' },
            sample_rate: { type: 'integer', description: 'Output sample rate in Hz (8000–192000). Overrides the quality preset.' },
            channels: { type: 'integer', description: 'Output channel count, 1–8. Overrides the quality preset.' },
          },
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
        },
        required: ['path'],
        additionalProperties: true,
      },
      render: (_args, value) => renderOutput(value),
    },
    timeoutMs: 5 * 60_000,
    isConcurrencySafe: () => true,
    presentCall: args => ({ card: 'generic', kind: 'read', title: 'Read video', rawInput: args }),
    presentResult: (_args, result) => ({
      card: 'generic',
      title: result.isError ? 'Video read failed' : 'Video read',
      content: result.content,
    }),
    async execute(rawArgs, exec) {
      const args = record(rawArgs) ?? {}
      const input = typeof args.path === 'string' ? args.path.trim() : ''
      if (input === '') throw new ReadVideoError('path must be a non-empty string.', 'VIDEO_READ_INVALID_PATH')

      let videoPath
      try {
        videoPath = resolvePath(input, exec)
      } catch (error) {
        throw toolError(error) ?? new ReadVideoError('Invalid video path.', 'VIDEO_READ_INVALID_PATH')
      }
      const info = await stat(videoPath).catch(() => undefined)
      if (info?.isFile() !== true) throw new ReadVideoError(`No video file at ${videoPath}.`, 'VIDEO_READ_NOT_FOUND')

      const tools = await locateFfmpeg()
      if (tools === undefined) {
        throw new ReadVideoError(
          'Reading video needs ffmpeg and ffprobe on this host, or DSH_FFMPEG / DSH_FFPROBE pointing to them.',
          'VIDEO_READ_UNAVAILABLE',
        )
      }

      const signal = exec?.signal
      let metadata
      try {
        metadata = await probeVideo(tools, videoPath, signal)
      } catch (error) {
        const known = toolError(error)
        if (known !== undefined) throw known
        if (signal?.aborted === true) throw error
        throw new ReadVideoError('The video could not be read.', 'VIDEO_READ_UNREADABLE')
      }

      if (args.metadata_only === true) return { path: videoPath, metadata }

      const readOptions = {}
      const start = finiteNumber(args.start_seconds)
      if (start !== undefined) readOptions.start_seconds = start
      const end = finiteNumber(args.end_seconds)
      if (end !== undefined) readOptions.end_seconds = end
      if (Array.isArray(args.modalities)) readOptions.modalities = args.modalities
      const fps = finiteNumber(args.fps)
      if (fps !== undefined) readOptions.fps = fps
      const width = finiteNumber(args.width)
      if (width !== undefined) readOptions.width = width
      const height = finiteNumber(args.height)
      if (height !== undefined) readOptions.height = height
      if (record(args.crop) !== undefined) readOptions.crop = args.crop
      if (args.audio !== undefined) readOptions.audio = args.audio

      let request
      try {
        request = normalizeVideoRead(readOptions, metadata)
      } catch (error) {
        const known = toolError(error)
        if (known !== undefined) throw known
        throw error
      }

      let read
      try {
        read = await readVideoSegment(tools, videoPath, request, metadata, signal)
      } catch (error) {
        const known = toolError(error)
        if (known !== undefined) throw known
        if (signal?.aborted === true) throw error
        throw new ReadVideoError('The video range could not be decoded.', 'VIDEO_READ_UNREADABLE')
      }

      const frames = []
      for (const frame of read.frames) {
        const image = await files.saveImage({
          data: frame.data,
          mediaType: 'image/jpeg',
          name: `video-frame-${frame.timestamp_seconds.toFixed(3)}s.jpg`,
        })
        frames.push({ timestamp_seconds: frame.timestamp_seconds, image })
      }

      let audioCapability = { audio_input_supported: null, reason: 'audio_input_capability_unknown' }
      if (request.modalities.includes('audio') && read.audio !== undefined) {
        try {
          const resolved = await resolveAudioCapability(exec, signal)
          if (record(resolved) !== undefined) audioCapability = resolved
        } catch (error) {
          if (signal?.aborted === true) throw error
          audioCapability = { audio_input_supported: null, reason: 'audio_input_capability_probe_failed' }
        }
      }

      const notes = []
      let audio
      if (request.modalities.includes('audio')) {
        if (read.audio === undefined) {
          notes.push(metadata.has_audio ? 'The range has no audible samples.' : 'The video has no soundtrack.')
        } else if (typeof files.saveFile !== 'function') {
          notes.push('This DSH cannot store the soundtrack, so no audio is returned.')
        } else {
          const name = `video-audio-${read.audio.start_seconds.toFixed(3)}-${read.audio.end_seconds.toFixed(3)}s.wav`
          const audioOptions = request.audio ?? { mode: 'auto', quality: 'balanced', track: 0, sample_rate: 24000, channels: 1 }
          const audioBytes = read.audio.data.byteLength
          const deliveryChoice = audioDelivery(
            audioOptions.mode,
            audioCapability,
            audioBytes,
            maxNativeAudioBytes,
          )
          const stored = await files.saveFile({ data: read.audio.data, name })
          const nativeAttachment = {
            attachmentId: stored.attachmentId,
            mediaType: NATIVE_AUDIO_MEDIA_TYPE,
            bytes: stored.bytes,
            name: stored.name ?? name,
            origin: 'dsh-file',
          }
          const sourceTrack = Array.isArray(metadata.audio_tracks) ? metadata.audio_tracks[audioOptions.track] : undefined
          const outFormat = read.audio.format ?? {}
          const outSampleRate = outFormat.sampleRate ?? audioOptions.sample_rate
          const outChannels = outFormat.channels ?? audioOptions.channels
          audio = {
            start_seconds: read.audio.start_seconds,
            end_seconds: read.audio.end_seconds,
            file: stored,
            native_attachment: nativeAttachment,
            quality: audioOptions.quality,
            track: audioOptions.track,
            ...(audioOptions.stream_index !== undefined ? { stream_index: audioOptions.stream_index } : {}),
            format: {
              container: 'wav',
              codec: 'pcm_s16le',
              sample_rate: outSampleRate,
              channels: outChannels,
              bits_per_sample: outFormat.bitsPerSample ?? 16,
              frames: read.audio.frames,
              duration_seconds: outSampleRate > 0 ? Math.round((read.audio.frames / outSampleRate) * 1e6) / 1e6 : null,
            },
            source: sourceTrack !== undefined ? {
              track: sourceTrack.track,
              stream_index: sourceTrack.stream_index,
              codec: sourceTrack.codec,
              sample_rate: sourceTrack.sample_rate,
              channels: sourceTrack.channels,
              channel_layout: sourceTrack.channel_layout,
            } : null,
            conversions: {
              resampled: sourceTrack?.sample_rate == null ? null : sourceTrack.sample_rate !== outSampleRate,
              channels_mixed: sourceTrack?.channels == null ? null : sourceTrack.channels !== outChannels,
            },
            delivery: deliveryChoice.delivery,
          }
        }
      }

      return {
        path: videoPath,
        start_seconds: request.start_seconds,
        end_seconds: request.end_seconds,
        fps: request.fps,
        frames,
        ...(audio !== undefined ? { audio } : {}),
        ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
      }
    },
  }
}
