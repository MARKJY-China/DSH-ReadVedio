/**
 * A narrow bridge for pi-ai routes that support audio on the wire but do not
 * declare it in DSH's provider model metadata. It also bypasses pi-ai's
 * text/image-only content conversion by turning our audio blocks into temporary
 * user-message placeholders and replacing those placeholders in `onPayload`
 * with Responses API `input_audio` parts.
 *
 * The adapter-wrap / AsyncLocalStorage approach follows
 * huhu23333/dsh-astra-audio-input v0.3.0 (MIT), adapted here for read_video's
 * audio blocks and for explicit, verified provider/model/protocol routes.
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'

/**
 * Do not infer audio support from a model name. Each entry is a deliberately
 * verified combination of provider, model, wire protocol and base URL.
 * efgpt-free was verified on 2027-01-01: Chat Completions ignored input_audio,
 * while the Responses audio_url path transcribed a hidden random phrase.
 */
export const VERIFIED_PI_AI_AUDIO_ROUTES = Object.freeze([
  Object.freeze({
    provider: 'efgpt-free',
    model: 'gpt-6.3-astra',
    api: 'openai-responses',
    baseURL: 'https://e-flowcode.cc/v1',
  }),
])

const MAX_AUDIO_URL_BYTES = 50 * 1024 * 1024

function record(value) {
  return typeof value === 'object' && value !== null ? value : undefined
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function hasAudioBlocks(messages) {
  return Array.isArray(messages) && messages.some(message =>
    Array.isArray(message?.content) && message.content.some(block => block?.type === 'audio'))
}

/**
 * Read an audio attachment and encode the data URL expected by Responses API.
 */
async function loadAudioDataUrl(ctx, block, signal) {
  const attachment = record(block?.attachment)
  if (attachment === undefined
    || typeof attachment.attachmentId !== 'string'
    || typeof attachment.mediaType !== 'string'
    || !attachment.mediaType.startsWith('audio/')) {
    throw new Error('The read_video audio block has no readable audio attachment reference.')
  }
  const store = ctx.attachments
  if (store === undefined || typeof store.readFileStream !== 'function') {
    throw new Error('Pi-ai audio bridging requires the DSH attachment store.')
  }
  signal?.throwIfAborted?.()
  const chunks = []
  for await (const chunk of store.readFileStream(attachment, signal)) {
    signal?.throwIfAborted?.()
    chunks.push(Buffer.from(chunk))
  }
  const data = Buffer.concat(chunks)
  if (data.byteLength === 0) throw new Error('The read_video audio attachment is empty.')
  const url = `data:${attachment.mediaType};base64,${data.toString('base64')}`
  if (url.length > MAX_AUDIO_URL_BYTES) {
    throw new Error(`The audio data URL is ${url.length} bytes; the pi-ai Responses route accepts at most ${MAX_AUDIO_URL_BYTES}.`)
  }
  return url
}

/**
 * Move audio blocks out of tool messages (where pi-ai's Responses converter
 * cannot represent them) into synthetic user messages. Each occurrence gets a
 * unique text token that replaceAudioTokens swaps for an input_audio part.
 */
export async function prepareAudioMessages(messages, loadAudioDataUrl, options = {}) {
  const prefix = options.prefix ?? `__dsh_video_audio_${randomUUID()}_`
  const tokens = new Map()
  const cache = new Map()
  const output = []
  let pending = []
  let count = 0
  let changed = false

  async function tokenFor(block) {
    const attachmentId = block.attachment.attachmentId
    let url = cache.get(attachmentId)
    if (url === undefined) {
      url = await loadAudioDataUrl(block)
      cache.set(attachmentId, url)
    }
    const token = `${prefix}${count++}__`
    tokens.set(token, url)
    return token
  }

  async function flushPending() {
    if (pending.length === 0) return
    const content = [{ type: 'text', text: 'Audio returned by read_video:' }]
    for (const block of pending) content.push({ type: 'text', text: await tokenFor(block) })
    output.push({ role: 'user', content })
    pending = []
  }

  for (const message of messages) {
    if (!record(message) || !Array.isArray(message.content)) {
      await flushPending()
      output.push(message)
      continue
    }
    const audioBlocks = message.content.filter(block => record(block)?.type === 'audio')
    if (audioBlocks.length === 0) {
      if (message.role !== 'tool') await flushPending()
      output.push(message)
      continue
    }
    changed = true
    if (message.role === 'tool') {
      pending.push(...audioBlocks)
      output.push({
        ...message,
        content: message.content.filter(block => record(block)?.type !== 'audio'),
      })
      continue
    }
    await flushPending()
    if (message.role === 'user') {
      const content = []
      for (const block of message.content) {
        if (record(block)?.type === 'audio') content.push({ type: 'text', text: await tokenFor(block) })
        else content.push(block)
      }
      output.push({ ...message, content })
      continue
    }
    output.push({
      ...message,
      content: message.content.filter(block => record(block)?.type !== 'audio'),
    })
    const content = []
    for (const block of audioBlocks) content.push({ type: 'text', text: await tokenFor(block) })
    output.push({ role: 'user', content: [{ type: 'text', text: 'Audio returned by read_video:' }, ...content] })
  }
  await flushPending()
  return { messages: output, tokens, prefix, changed }
}

/**
 * Replace every token in an OpenAI Responses payload with input_audio parts.
 * Throws if any token was lost or duplicated — never silently drops audio.
 */
export function replaceAudioTokens(payload, tokens, prefix) {
  if (!Array.isArray(payload?.input)) {
    throw new Error('The pi-ai audio bridge expected an OpenAI Responses payload with input[].')
  }
  const remaining = new Map(tokens)
  const pattern = new RegExp(`(${escapeRegExp(prefix)}\\d+__)`, 'g')
  const input = payload.input.map(item => {
    if (!record(item) || item.role !== 'user') return item
    if (typeof item.content === 'string') {
      if (!item.content.includes(prefix)) return item
      const content = item.content.split(pattern).filter(Boolean).map(piece => {
        if (!remaining.has(piece)) {
          if (tokens.has(piece)) throw new Error('The pi-ai audio bridge saw a duplicate audio placeholder.')
          return { type: 'input_text', text: piece }
        }
        const url = remaining.get(piece)
        remaining.delete(piece)
        return { type: 'input_audio', audio_url: url }
      })
      return { ...item, content }
    }
    if (!Array.isArray(item.content)) return item
    let changed = false
    const content = item.content.flatMap(part => {
      if (!record(part) || part.type !== 'input_text'
        || typeof part.text !== 'string' || !part.text.includes(prefix)) return [part]
      changed = true
      return part.text.split(pattern).filter(Boolean).map(piece => {
        if (!remaining.has(piece)) {
          if (tokens.has(piece)) throw new Error('The pi-ai audio bridge saw a duplicate audio placeholder.')
          return { ...part, text: piece }
        }
        const url = remaining.get(piece)
        remaining.delete(piece)
        return { type: 'input_audio', audio_url: url }
      })
    })
    return changed ? { ...item, content } : item
  })
  if (remaining.size > 0) {
    throw new Error(`The pi-ai audio bridge could not place ${remaining.size} audio part(s) in the Responses payload.`)
  }
  return { ...payload, input }
}

function failureStream(message) {
  return (async function* () {
    yield {
      type: 'finish',
      reason: {
        kind: 'error',
        failure: { code: 'VIDEO_READ_AUDIO_BRIDGE_UNAVAILABLE', message },
      },
    }
  })()
}

export function createPiAiAudioBridge(ctx, options = {}) {
  const llm = ctx.get?.('llm')
  if (llm === undefined || typeof llm.registration !== 'function' || typeof ctx.on !== 'function') {
    return { supports: () => false }
  }
  const routes = options.routes ?? VERIFIED_PI_AI_AUDIO_ROUTES
  const scope = new AsyncLocalStorage()
  const bridges = new Map()

  function routeFor(provider, model) {
    return routes.find(route => route.provider === provider && route.model === model)
  }

  function descriptorFor(provider, model) {
    try {
      const adapter = llm.registration(provider)?.adapter
      const descriptor = adapter?.current?.().models?.getModel?.(provider, model)
      return { adapter, descriptor }
    } catch {
      return { adapter: undefined, descriptor: undefined }
    }
  }

  function supports(provider, model) {
    const route = routeFor(provider, model)
    if (route === undefined) return false
    const { adapter, descriptor } = descriptorFor(provider, model)
    return descriptor?.api === route.api
      && typeof descriptor?.baseUrl === 'string'
      && descriptor.baseUrl.replace(/\/+$/, '') === route.baseURL.replace(/\/+$/, '')
      && !(Array.isArray(descriptor?.input) && descriptor.input.includes('audio'))
      && typeof adapter?.streamWithSnapshot === 'function'
  }

  function attach(adapter) {
    if (bridges.has(adapter)) return adapter.streamWithSnapshot === bridges.get(adapter).wrapper
    const original = adapter?.streamWithSnapshot
    if (typeof original !== 'function' || !Object.isExtensible(adapter)) return false
    const descriptor = Object.getOwnPropertyDescriptor(adapter, 'streamWithSnapshot')
    if (descriptor !== undefined && !descriptor.configurable) return false
    function wrapper(generateOptions, snapshot) {
      const call = scope.getStore()
      if (!call
        || call.adapter !== this
        || call.options.model !== generateOptions.model
        || call.options.provider !== generateOptions.provider
        || call.options.sessionId !== generateOptions.sessionId
        || call.options.signal !== generateOptions.signal
        || generateOptions.purpose) {
        return original.call(this, generateOptions, snapshot)
      }
      return dispatch(original, this, generateOptions, snapshot, call)
    }
    Object.defineProperty(adapter, 'streamWithSnapshot', { value: wrapper, writable: true, configurable: true })
    bridges.set(adapter, { wrapper, descriptor })
    return true
  }

  async function* dispatch(original, adapter, generateOptions, snapshot, call) {
    const model = snapshot.models.getModel(generateOptions.provider, generateOptions.model)
    if (model?.api !== 'openai-responses') {
      yield* original.call(adapter, generateOptions, snapshot)
      return
    }
    const prepared = await prepareAudioMessages(
      generateOptions.messages,
      block => loadAudioDataUrl(call.ctx, block, generateOptions.signal),
    )
    if (!prepared.changed) {
      yield* original.call(adapter, generateOptions, snapshot)
      return
    }
    const local = Object.create(snapshot.models)
    local.streamSimple = (selectedModel, context, controls) => snapshot.models.streamSimple(
      selectedModel,
      context,
      {
        ...controls,
        async onPayload(payload, target) {
          const base = await controls.onPayload?.(payload, target) ?? payload
          return replaceAudioTokens(base, prepared.tokens, prepared.prefix)
        },
      },
    )
    yield* original.call(adapter, { ...generateOptions, messages: prepared.messages }, { ...snapshot, models: local })
  }

  ctx.on('llm/stream', (generateOptions, next) => {
    if (!record(generateOptions)
      || generateOptions.purpose
      || !supports(generateOptions.provider, generateOptions.model)
      || !hasAudioBlocks(generateOptions.messages)) {
      return next()
    }
    const adapter = descriptorFor(generateOptions.provider, generateOptions.model).adapter
    if (!attach(adapter)) {
      return failureStream('The current pi-ai adapter no longer supports native audio bridging. read_video should fall back to a WAV attachment.')
    }
    const call = { ctx, options: generateOptions, adapter, llm }
    const stream = scope.run(call, next)
    return {
      [Symbol.asyncIterator]() {
        const iterator = scope.run(call, () => stream[Symbol.asyncIterator]())
        return {
          next: () => scope.run(call, () => iterator.next()),
          return: async () => scope.run(call, () => iterator.return?.() ?? { done: true }),
        }
      },
    }
  })

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      for (const [adapter, { wrapper, descriptor }] of bridges) {
        if (adapter.streamWithSnapshot !== wrapper) continue
        if (descriptor === undefined) delete adapter.streamWithSnapshot
        else Object.defineProperty(adapter, 'streamWithSnapshot', descriptor)
      }
      bridges.clear()
      scope.disable()
    }, 'dsh-video-read: restore pi-ai audio bridge')
  }

  return { supports }
}
