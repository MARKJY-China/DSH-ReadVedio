/**
 * Codex-shaped regular function tool for video inspection.
 *
 * The Responses API's native `video_read` tool is not available through every
 * gateway. This adapter mirrors its metadata / segment-read shape for ordinary
 * function calling while reusing the local ffprobe / ffmpeg reader.
 */

import { ReadVideoError, READ_VIDEO_SUMMARY_PREFIX } from './video-tool.js'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'

export const VIDEO_READ_TOOL_NAME = 'video_read'
export const VIDEO_READ_SUMMARY_PREFIX = 'video_read result: '
const VIDEO_ID_PREFIX = 'vid1_'

function record(value) {
  return typeof value === 'object' && value !== null ? value : undefined
}

/** Make an opaque, stable ID for one canonical local video path. */
export function encodeVideoId(path) {
  return `${VIDEO_ID_PREFIX}${Buffer.from(path, 'utf8').toString('base64url')}`
}

/** Resolve a video ID issued by this tool. IDs are opaque, not filesystem paths. */
export function decodeVideoId(id) {
  if (typeof id !== 'string' || !id.startsWith(VIDEO_ID_PREFIX)) {
    throw new ReadVideoError('video_id must be an opaque ID returned by video_read.', 'VIDEO_READ_INVALID_VIDEO_ID')
  }
  const path = Buffer.from(id.slice(VIDEO_ID_PREFIX.length), 'base64url').toString('utf8')
  if (path === '' || path.includes('\0') || encodeVideoId(path) !== id) {
    throw new ReadVideoError('video_id is not a valid opaque ID returned by video_read.', 'VIDEO_READ_INVALID_VIDEO_ID')
  }
  return path
}

function oneSource(args) {
  const videoId = typeof args.video_id === 'string' && args.video_id.trim() !== '' ? args.video_id.trim() : undefined
  const path = typeof args.path === 'string' && args.path.trim() !== '' ? args.path.trim() : undefined
  if (videoId === undefined && path === undefined) {
    throw new ReadVideoError('Pass a video_id returned by video_read, or a path for the first metadata read.', 'VIDEO_READ_INVALID_SOURCE')
  }
  // Models often fill every optional field. A follow-up read can therefore
  // carry both the opaque ID and the original path; the ID is the stable one.
  return videoId === undefined ? path : decodeVideoId(videoId)
}

function renderCodexOutput(baseTool, value) {
  const blocks = baseTool.output.render({}, value)
  const first = blocks[0]
  if (first?.type === 'text' && typeof first.text === 'string'
    && first.text.startsWith(READ_VIDEO_SUMMARY_PREFIX)) {
    try {
      const summary = JSON.parse(first.text.slice(READ_VIDEO_SUMMARY_PREFIX.length))
      blocks[0] = {
        ...first,
        text: VIDEO_READ_SUMMARY_PREFIX + JSON.stringify({
          video_id: value.video_id,
          action: value.action,
          ...summary,
        }),
      }
    } catch {
      // Keep the underlying readable result if its summary shape ever changes.
    }
  }
  return blocks
}

/**
 * Build a Codex-shaped video_read tool around the existing read_video reader.
 * @param baseTool - the local read_video definition whose execute/render implementation is reused.
 * @returns a regular DSH tool with metadata/read actions and an opaque video_id.
 */
export function createVideoReadTool(baseTool, options = {}) {
  const metadataCache = new Map()
  const readCache = new Map()
  const remember = (cache, key, value) => {
    if (cache.size >= 32) cache.delete(cache.keys().next().value)
    cache.set(key, value)
  }
  const canonical = (target, exec) => {
    if (typeof options.resolvePath === 'function') return options.resolvePath(target, exec)
    return isAbsolute(target) ? target : undefined
  }
  const fileIdentity = async path => {
    if (path === undefined) return undefined
    const info = await stat(path).catch(() => undefined)
    return info?.isFile() === true ? `${info.mtimeMs}:${info.size}` : undefined
  }

  return {
    name: VIDEO_READ_TOOL_NAME,
    description: 'Inspect a local video in a Codex-style flow. First call action "metadata" with a local path '
      + '(or a previously issued video_id) to receive an opaque video_id and video metadata. Then call action "read" '
      + 'with that video_id and a time range. Use modalities ["frames"], ["audio"], or both. Frames are sampled at '
      + 'frames.fps (default 1) from start_seconds up to, but not including, end_seconds; frames.size resizes after '
      + 'frames.crop (a source-pixel rectangle). Omit frames for audio-only reads. The tool works for any DSH model '
      + 'whose video/Codex permission is enabled in the plugin. Irrelevant optional fields are ignored.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['metadata', 'read'],
          description: '"metadata" returns the video duration, dimensions, source fps and audio-track facts. "read" extracts a range.',
        },
        video_id: {
          type: 'string',
          description: 'Opaque ID returned by a previous video_read metadata or read call. Never pass a filesystem path as video_id.',
        },
        path: {
          type: 'string',
          description: 'Local video path for the first metadata call, or a convenience for a direct read. Prefer the returned video_id for follow-up reads.',
        },
        start_seconds: {
          type: 'number',
          description: 'Start of the range in seconds from the beginning. Default 0.',
        },
        end_seconds: {
          type: 'number',
          description: 'End of the range (exclusive). Defaults to the plugin default span after the start, clamped to the video.',
        },
        modalities: {
          type: 'array',
          items: { type: 'string', enum: ['frames', 'audio'] },
          description: 'What to return for the range. Default ["frames"].',
        },
        frames: {
          type: 'object',
          additionalProperties: false,
          description: 'Frame sampling options for action "read" when modalities includes "frames"; ignored otherwise.',
          properties: {
            fps: {
              type: 'number',
              description: 'Frames per second to sample. Default 1; capped by the reader limit.',
            },
            size: {
              type: 'object',
              additionalProperties: false,
              description: 'Output frame dimensions after cropping. Omit to fit the reader default edge.',
              properties: {
                width: { type: 'integer' },
                height: { type: 'integer' },
              },
            },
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
          },
        },
        audio: {
          type: 'object',
          additionalProperties: false,
          description: 'Optional audio options when modalities includes "audio"; ignored otherwise. Fields: mode, quality, track, sample_rate, channels. Defaults are balanced 24 kHz mono WAV with automatic native delivery when supported.',
          properties: {
            mode: { type: 'string', enum: ['auto', 'native', 'attachment'] },
            quality: { type: 'string', enum: ['balanced', 'speech', 'original'] },
            track: { type: 'integer' },
            sample_rate: { type: 'integer' },
            channels: { type: 'integer' },
          },
        },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          video_id: { type: 'string' },
          action: { type: 'string' },
        },
        required: ['path', 'video_id', 'action'],
        additionalProperties: true,
      },
      render: (_args, value) => renderCodexOutput(baseTool, value),
    },
    timeoutMs: baseTool.timeoutMs ?? 5 * 60_000,
    isConcurrencySafe: () => true,
    presentCall: args => ({ card: 'generic', kind: 'read', title: `Video read (${record(args)?.action ?? 'metadata'})`, rawInput: args }),
    presentResult: (_args, result) => ({
      card: 'generic',
      title: result.isError ? 'Video read failed' : 'Video read',
      content: result.content,
    }),
    async execute(rawArgs, exec) {
      const args = record(rawArgs) ?? {}
      const action = args.action
      if (action !== 'metadata' && action !== 'read') {
        throw new ReadVideoError('action must be "metadata" or "read".', 'VIDEO_READ_INVALID_ACTION')
      }
      const target = oneSource(args)
      const canonicalPath = canonical(target, exec)
      const resolvedTarget = canonicalPath ?? target
      const identity = canonicalPath === undefined ? undefined : await fileIdentity(resolvedTarget)
      if (action === 'metadata') {
        const cacheKey = identity === undefined ? undefined : `${resolvedTarget}\0${identity}`
        if (cacheKey !== undefined && metadataCache.has(cacheKey)) {
          const cached = metadataCache.get(cacheKey)
          return { ...cached, video_id: encodeVideoId(cached.path), action: 'metadata' }
        }
        const base = await baseTool.execute({ path: resolvedTarget, metadata_only: true }, exec)
        if (cacheKey !== undefined) remember(metadataCache, cacheKey, base)
        return { ...base, video_id: encodeVideoId(base.path), action: 'metadata' }
      }

      const baseArgs = { path: resolvedTarget }
      for (const key of ['start_seconds', 'end_seconds', 'modalities']) {
        if (args[key] !== undefined) baseArgs[key] = args[key]
      }
      const modalities = Array.isArray(args.modalities) ? args.modalities : undefined
      const wantsFrames = modalities === undefined || modalities.includes('frames')
      const wantsAudio = modalities !== undefined && modalities.includes('audio')
      if (wantsFrames) {
        const frames = record(args.frames)
        if (frames !== undefined) {
          if (frames.fps !== undefined) baseArgs.fps = frames.fps
          if (frames.crop !== undefined) baseArgs.crop = frames.crop
          const size = record(frames.size)
          if (size?.width !== undefined) baseArgs.width = size.width
          if (size?.height !== undefined) baseArgs.height = size.height
        }
      }
      if (wantsAudio && args.audio !== undefined) baseArgs.audio = args.audio
      const cacheKey = identity === undefined
        ? undefined
        : JSON.stringify({ path: resolvedTarget, identity, args: baseArgs })
      if (cacheKey !== undefined && readCache.has(cacheKey)) {
        const cached = readCache.get(cacheKey)
        return { ...cached, video_id: encodeVideoId(cached.path), action: 'read' }
      }
      const base = await baseTool.execute(baseArgs, exec)
      if (cacheKey !== undefined) remember(readCache, cacheKey, base)
      return { ...base, video_id: encodeVideoId(base.path), action: 'read' }
    },
  }
}
