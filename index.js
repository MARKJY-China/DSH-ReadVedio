import { isAbsolute, resolve } from 'node:path'
import z from '@deepseek-ai/schemastery'
import { createPiAiAudioBridge } from './pi-ai-audio-bridge.js'
import { createVideoReadTool, VIDEO_READ_TOOL_NAME } from './video-read-tool.js'
import { createReadVideoTool, ReadVideoError } from './video-tool.js'

export const inject = ['tools', 'attachments']
export const Config = z.object({
  videoModels: z.array(z.string()).default([]).volatile(),
  codexModels: z.array(z.string()).default([]).volatile(),
})
// These routes are served by dsh-chatgpt-subscription's own video_read. Do
// not offer a second definition with the same name on the same Agent.
const SUBSCRIPTION_VIDEO_READ_PROVIDERS = new Set(['codex-chatgpt', 'chatgpt-api', 'sub2api', 'command-code'])

function withoutQuotes(value) {
  const trimmed = value.trim()
  if (trimmed.length >= 2
    && ((trimmed.startsWith('"') && trimmed.endsWith('"'))
      || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

export function apply(ctx, config = {}) {
  const audioBridge = createPiAiAudioBridge(ctx)
  const configuredList = field => {
    const raw = config?.[field]
    const value = Array.isArray(raw) ? raw : raw?.get?.()
    return Array.isArray(value) ? value : []
  }
  const codexEnabled = agent => {
    try {
      const selection = agent?.model?.current?.()
      if (typeof selection?.provider !== 'string' || typeof selection?.model !== 'string') return false
      if (SUBSCRIPTION_VIDEO_READ_PROVIDERS.has(selection.provider)) return false
      const key = `${selection.provider}/${selection.model}`
      return configuredList('videoModels').includes(key) && configuredList('codexModels').includes(key)
    } catch {
      return false
    }
  }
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

  const resolveAudioCapability = async (exec, signal) => {
    const session = exec?.agent?.session
    let route
    try {
      route = session?.requestContext?.()
    } catch {
      // Fall back to the request header below.
    }
    if (route === undefined) {
      try {
        route = session?.requestHeader?.()?.config
      } catch {
        // Leave the route unknown; audio falls back to an attachment.
      }
    }
    const provider = typeof route?.provider === 'string' ? route.provider : undefined
    const model = typeof route?.model === 'string' ? route.model : undefined
    if (provider === undefined || model === undefined) {
      return { audio_input_supported: null, reason: 'current_route_unavailable' }
    }

    let llm
    try {
      llm = ctx.get('llm')
    } catch {
      // Treated as unavailable below.
    }
    if (llm === undefined || typeof llm.resolveModelInfo !== 'function') {
      return { audio_input_supported: null, provider, model, reason: 'llm_service_unavailable' }
    }
    try {
      const info = await llm.resolveModelInfo(provider, model, signal)
      const supported = Array.isArray(info?.inputModalities) && info.inputModalities.includes('audio')
      if (supported) {
        return { audio_input_supported: true, provider, model, transport: 'dsh-audio-block' }
      }
      if (audioBridge.supports(provider, model)) {
        return { audio_input_supported: true, provider, model, transport: 'pi-ai-audio-bridge' }
      }
      return {
        audio_input_supported: false,
        provider,
        model,
        reason: 'model_does_not_advertise_audio_input',
      }
    } catch (error) {
      if (signal?.aborted === true) throw error
      if (audioBridge.supports(provider, model)) {
        return { audio_input_supported: true, provider, model, transport: 'pi-ai-audio-bridge' }
      }
      return { audio_input_supported: null, provider, model, reason: 'model_info_unavailable' }
    }
  }

  const tool = createReadVideoTool(ctx.attachments, { resolvePath, resolveAudioCapability })
  const videoReadTool = createVideoReadTool(tool, { resolvePath })
  ctx.effect(() => ctx.tools.register(tool), 'dsh-video-read: register read_video')
  if (typeof ctx.tools.include === 'function') {
    ctx.effect(() => ctx.tools.include({
      get: (name, agent) => name === VIDEO_READ_TOOL_NAME && codexEnabled(agent) ? videoReadTool : undefined,
      getAll: agent => codexEnabled(agent) ? [videoReadTool] : [],
    }), 'dsh-video-read: expose video_read for Codex-enabled models')
  }
}
