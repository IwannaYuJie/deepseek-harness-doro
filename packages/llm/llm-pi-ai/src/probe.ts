/**
 * Isolated capability tests for a pi-ai model draft.
 *
 * @module dsh-llm-pi-ai/probe
 */

import { attributionHeaders, LlmError } from '@deepseek-ai/dsh-llm'
import type {
  LlmCapabilityProbeResult,
  LlmModelProbeRequest,
  LlmModelProbeResult,
} from '@deepseek-ai/dsh-llm'
import {
  createModels,
  Type,
} from '@earendil-works/pi-ai'
import type {
  Api,
  AssistantMessage,
  Context,
  Model,
  Provider,
  SimpleStreamOptions,
} from '@earendil-works/pi-ai'
import { catalogModels, catalogProvider } from './catalog.ts'
import { buildProvider } from './provider.ts'

const PROBE_PROVIDER = 'dsh-probe'
const PROBE_TOOL = 'capability_probe'
const PROBE_TIMEOUT_MS = 10_000
const DEFAULT_CONTEXT_WINDOW = 8_192
const DEFAULT_MAX_TOKENS = 64
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
const PROBE_HEADERS = attributionHeaders()

/** Explicit capability rejection phrases accepted as negative evidence. */
const UNSUPPORTED_PHRASE = '(?:unsupported|not supported|does not support)'
const IMAGE_PHRASE = '(?:image|vision|multimodal|input_image|image_url)'
const TOOL_PHRASE = '(?:tool|function)[\\s_-]?(?:call|calling|choice|use)?'
const CAPABILITY_REJECTION = {
  image: new RegExp(`${IMAGE_PHRASE}[\\s\\S]{0,120}${UNSUPPORTED_PHRASE}|${UNSUPPORTED_PHRASE}[\\s\\S]{0,120}${IMAGE_PHRASE}`, 'i'),
  tools: new RegExp(`${TOOL_PHRASE}[\\s\\S]{0,120}${UNSUPPORTED_PHRASE}|${UNSUPPORTED_PHRASE}[\\s\\S]{0,120}${TOOL_PHRASE}`, 'i'),
} as const

/** A successful provider completion proves the tested request class was accepted. */
function supported(): LlmCapabilityProbeResult {
  return { status: 'supported' }
}

/** Preserve an ambiguous or transient diagnostic without over-claiming. */
function unknown(message?: string): LlmCapabilityProbeResult {
  return { status: 'unknown', ...message === undefined ? {} : { message } }
}

/** Report only a capability-specific rejection as unsupported. */
function rejected(kind: keyof typeof CAPABILITY_REJECTION, message: string): LlmCapabilityProbeResult {
  return CAPABILITY_REJECTION[kind].test(message)
    ? { status: 'unsupported', message }
    : unknown(message)
}

/** Turn a pi-ai terminal response into a safe diagnostic. */
function responseFailure(message: AssistantMessage): string | undefined {
  if (message.stopReason !== 'error' && message.stopReason !== 'aborted') return undefined
  return message.errorMessage ?? `provider ended the ${message.stopReason} probe without a diagnostic`
}

/** Probe-local model with draft endpoint facts applied over installed metadata when available. */
function modelOf(request: LlmModelProbeRequest): Model<Api> {
  const installed = request.provider === undefined ? undefined : catalogModels(request.provider).get(request.model)
  const providerBaseURL = request.provider === undefined ? undefined : catalogProvider(request.provider)?.baseUrl
  const api = request.api ?? installed?.api ?? 'openai-completions'
  const baseUrl = request.baseURL ?? installed?.baseUrl ?? providerBaseURL
  if (baseUrl === undefined || baseUrl.length === 0) {
    throw new LlmError('model probing needs a baseURL for a model the installed catalog does not describe', 'INVALID_PROBE')
  }
  return {
    ...installed,
    id: request.model,
    name: installed?.name ?? request.model,
    api,
    provider: PROBE_PROVIDER,
    baseUrl,
    reasoning: installed?.reasoning ?? false,
    input: ['text', 'image'],
    cost: installed?.cost ?? NO_COST,
    contextWindow: installed?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    maxTokens: installed?.maxTokens ?? DEFAULT_MAX_TOKENS,
  }
}

/** Draft-aware transient provider; no collection or credential survives the call. */
function providerOf(request: LlmModelProbeRequest, model: Model<Api>): Provider {
  if (request.provider !== undefined && request.api === undefined && request.baseURL === undefined) {
    const installed = catalogProvider(request.provider)
    if (installed !== undefined) {
      return {
        id: PROBE_PROVIDER,
        name: 'Capability Probe',
        ...installed.baseUrl === undefined ? {} : { baseUrl: installed.baseUrl },
        auth: installed.auth,
        getModels: () => [model],
        stream: (target, context, options) => installed.stream(
          { ...target, provider: request.provider as never }, context, options,
        ),
        streamSimple: (target, context, options) => installed.streamSimple(
          { ...target, provider: request.provider as never }, context, options,
        ),
      }
    }
  }
  return buildProvider({
    provider: PROBE_PROVIDER,
    displayName: 'Capability Probe',
    api: model.api,
    baseURL: model.baseUrl,
    models: [model],
    namesCredential: request.apiKey !== undefined,
  })
}

/** Common request options with one hard operation deadline and no SDK retries. */
function options(request: LlmModelProbeRequest, signal: AbortSignal): SimpleStreamOptions {
  return {
    ...request.apiKey === undefined ? {} : { apiKey: request.apiKey },
    signal,
    timeoutMs: PROBE_TIMEOUT_MS,
    maxRetries: 0,
    maxTokens: 16,
    headers: PROBE_HEADERS,
  }
}

/** Force the dummy tool for protocols whose pi-ai implementation exposes tool choice. */
function toolOptions(
  request: LlmModelProbeRequest,
  signal: AbortSignal,
  api: Api,
): SimpleStreamOptions & { toolChoice?: unknown } {
  const base = options(request, signal)
  switch (api) {
    case 'openai-completions':
      return {
        ...base,
        toolChoice: { type: 'function', function: { name: PROBE_TOOL } },
      }
    case 'openai-responses':
      return {
        ...base,
        toolChoice: { type: 'function', name: PROBE_TOOL },
      }
    case 'anthropic-messages':
      return {
        ...base,
        toolChoice: { type: 'tool', name: PROBE_TOOL },
      }
    default:
      return base
  }
}

/** Complete one probe request and translate thrown failures into an assistant-style diagnostic. */
async function complete(
  provider: Provider,
  model: Model<Api>,
  request: LlmModelProbeRequest,
  context: Context,
  signal: AbortSignal,
  selected: SimpleStreamOptions,
): Promise<AssistantMessage> {
  const models = createModels()
  models.setProvider(provider)
  return models.completeSimple(model, context, {
    ...selected,
    ...request.apiKey === undefined ? {} : { apiKey: request.apiKey },
    signal,
  })
}

/**
 * Test one draft model without creating a Harness Session or executing a tool.
 * @param request - draft endpoint facts and model to probe.
 * @param storedApiKey - resolver for stored route key when omitted from request.
 * @returns capability probe conclusions for text, image, and tools.
 */
export async function probeModel(
  request: LlmModelProbeRequest,
  storedApiKey?: () => Promise<string | undefined>,
): Promise<LlmModelProbeResult> {
  const model = modelOf(request)
  const supplied = request.apiKey ?? await storedApiKey?.()
  const effective = supplied === undefined ? request : { ...request, apiKey: supplied }
  const provider = providerOf(effective, model)
  const controller = new AbortController()
  const signal = AbortSignal.any(
    [request.signal, controller.signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)].filter((s): s is AbortSignal => s !== undefined),
  )
  const textContext: Context = {
    messages: [{ role: 'user', content: 'Reply OK.', timestamp: 0 }],
  }
  const imageContext: Context = {
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: 'Reply OK.' },
        { type: 'image', data: TINY_PNG, mimeType: 'image/png' },
      ],
      timestamp: 0,
    }],
  }
  const toolsContext: Context = {
    messages: [{ role: 'user', content: `Call ${PROBE_TOOL} with value 1.`, timestamp: 0 }],
    tools: [{
      name: PROBE_TOOL,
      description: 'Capability probe. Return value 1.',
      parameters: Type.Object({ value: Type.Literal(1) }),
    }],
  }
  try {
    const textMessage = await complete(provider, model, effective, textContext, signal, options(effective, signal))
    const textFailure = responseFailure(textMessage)
    const text = textFailure === undefined ? supported() : unknown(textFailure)
    if (text.status !== 'supported') {
      return { text, image: unknown(text.message), tools: unknown(text.message) }
    }

    let image: LlmCapabilityProbeResult
    try {
      const imageMessage = await complete(provider, model, effective, imageContext, signal, options(effective, signal))
      const imageFailure = responseFailure(imageMessage)
      image = imageFailure === undefined ? supported() : rejected('image', imageFailure)
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      image = unknown(message)
    }

    let tools: LlmCapabilityProbeResult
    try {
      const toolsMessage = await complete(provider, model, effective, toolsContext, signal, toolOptions(effective, signal, model.api))
      const toolsFailure = responseFailure(toolsMessage)
      const called = toolsMessage.content.some(block => block.type === 'toolCall' && block.name === PROBE_TOOL)
      tools = called
        ? supported()
        : toolsFailure === undefined ? unknown('provider returned no dummy tool call') : rejected('tools', toolsFailure)
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      tools = unknown(message)
    }

    return { text, image, tools }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    return { text: unknown(message), image: unknown(message), tools: unknown(message) }
  } finally {
    controller.abort('capability probe finished')
  }
}
