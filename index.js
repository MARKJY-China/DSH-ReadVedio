import { isAbsolute, resolve } from 'node:path'
import { createReadVideoTool, ReadVideoError } from './video-tool.js'

export const inject = ['tools', 'attachments']

function withoutQuotes(value) {
  const trimmed = value.trim()
  if (trimmed.length >= 2
    && ((trimmed.startsWith('"') && trimmed.endsWith('"'))
      || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

export function apply(ctx) {
  const resolvePath = (input, exec) => {
    const value = withoutQuotes(input)
    if (value === '') throw new ReadVideoError('path must be a non-empty string.', 'VIDEO_READ_INVALID_PATH')
    if (isAbsolute(value)) return value
    try {
      const workingDirectory = ctx.get('workingDirectory')
      const session = exec?.agent?.session
      if (session !== undefined && workingDirectory && typeof workingDirectory.get === 'function') {
        const cwd = workingDirectory.get(session)
        if (typeof cwd === 'string' && cwd !== '') return resolve(cwd, value)
      }
    } catch {
      // Fall through to the explicit error below.
    }
    throw new ReadVideoError(
      'Relative video paths need a session working directory. Pass an absolute path to the video file.',
      'VIDEO_READ_INVALID_PATH',
    )
  }

  const tool = createReadVideoTool(ctx.attachments, { resolvePath })
  ctx.effect(() => ctx.tools.register(tool), 'dsh-video-read: register read_video')
}
