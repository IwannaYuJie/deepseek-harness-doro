import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { probeModel } from '../src/probe.ts'

const servers: Server[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))))
})

interface RecordedRequest {
  body: Record<string, unknown>
  headers: IncomingMessage['headers']
}

async function openAiServer(
  answer: (body: Record<string, unknown>, response: ServerResponse) => void,
): Promise<{ url: string; requests: RecordedRequest[] }> {
  const requests: RecordedRequest[] = []
  const server = createServer((request, response) => {
    const chunks: Uint8Array[] = []
    request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
      requests.push({ body, headers: request.headers })
      answer(body, response)
    })
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  return { url: `http://127.0.0.1:${address.port}/v1`, requests }
}

function sse(response: ServerResponse, chunk: Record<string, unknown>): void {
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  response.write(`data: ${JSON.stringify(chunk)}\n\n`)
  response.end('data: [DONE]\n\n')
}

function textReply(response: ServerResponse): void {
  sse(response, {
    id: 'probe', object: 'chat.completion.chunk', created: 0, model: 'm',
    choices: [{ index: 0, delta: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
  })
}

describe('model capability probing', () => {
  it('proves text, image, and a forced dummy tool call without executing the tool', async () => {
    let call = 0
    const server = await openAiServer((_body, response) => {
      call++
      if (call < 3) { textReply(response); return }
      sse(response, {
        id: 'probe', object: 'chat.completion.chunk', created: 0, model: 'm',
        choices: [{
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'capability_probe', arguments: '{"value":1}' } }],
          },
          finish_reason: 'tool_calls',
        }],
      })
    })

    const result = await probeModel({
      model: 'm', baseURL: server.url, api: 'openai-completions', apiKey: 'probe-key',
    })

    expect(result).toEqual({
      text: { status: 'supported' }, image: { status: 'supported' }, tools: { status: 'supported' },
    })
    expect(server.requests).toHaveLength(3)
    expect(server.requests[0]?.headers.authorization).toBe('Bearer probe-key')
    expect(JSON.stringify(server.requests[1]?.body)).toContain('image_url')
    expect(server.requests[2]?.body.tool_choice).toEqual({
      type: 'function', function: { name: 'capability_probe' },
    })
  })

  it('records capability-specific rejections but keeps auth failures unknown', async () => {
    let call = 0
    const server = await openAiServer((_body, response) => {
      call++
      if (call === 1) { textReply(response); return }
      if (call === 2) {
        response.writeHead(400, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: 'image input is not supported by this model' } }))
        return
      }
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: 'tool calling is not supported by this model' } }))
    })

    const rejected = await probeModel({ model: 'm', baseURL: server.url, api: 'openai-completions', apiKey: 'k' })
    expect(rejected.text).toEqual({ status: 'supported' })
    expect(rejected.image.status).toBe('unsupported')
    expect(rejected.tools.status).toBe('unsupported')

    const auth = await openAiServer((_body, response) => {
      response.writeHead(401, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: 'invalid API key' } }))
    })
    const result = await probeModel({ model: 'm', baseURL: auth.url, api: 'openai-completions', apiKey: 'bad' })
    expect(result.text.status).toBe('unknown')
    expect(result.image.status).toBe('unknown')
    expect(result.tools.status).toBe('unknown')
    expect(auth.requests).toHaveLength(1)
  })

  it('resolves storedApiKey callback when apiKey is omitted from request', async () => {
    const server = await openAiServer((_body, response) => {
      textReply(response)
    })
    const storedApiKey = vi.fn(async () => 'resolved-secret-key')
    const result = await probeModel({ model: 'm', baseURL: server.url, api: 'openai-completions' }, storedApiKey)
    expect(storedApiKey).toHaveBeenCalledTimes(1)
    expect(result.text.status).toBe('supported')
    expect(server.requests[0]?.headers.authorization).toBe('Bearer resolved-secret-key')
  })

  it('preserves text and tools conclusions when image probe throws a network or server error', async () => {
    let call = 0
    const server = await openAiServer((_body, response) => {
      call++
      if (call === 1) { textReply(response); return }
      if (call === 2) {
        response.writeHead(500, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: 'internal server error during vision processing' } }))
        return
      }
      sse(response, {
        id: 'probe', object: 'chat.completion.chunk', created: 0, model: 'm',
        choices: [{
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'capability_probe', arguments: '{"value":1}' } }],
          },
          finish_reason: 'tool_calls',
        }],
      })
    })

    const result = await probeModel({ model: 'm', baseURL: server.url, api: 'openai-completions', apiKey: 'k' })
    expect(result.text).toEqual({ status: 'supported' })
    expect(result.image.status).toBe('unknown')
    expect(result.tools).toEqual({ status: 'supported' })
  })

  it('treats generic format or schema errors as unknown rather than unsupported', async () => {
    let call = 0
    const server = await openAiServer((_body, response) => {
      call++
      if (call === 1) { textReply(response); return }
      if (call === 2) {
        response.writeHead(400, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: 'invalid image_url format' } }))
        return
      }
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: 'invalid tool schema specification' } }))
    })

    const result = await probeModel({ model: 'm', baseURL: server.url, api: 'openai-completions', apiKey: 'k' })
    expect(result.text).toEqual({ status: 'supported' })
    expect(result.image.status).toBe('unknown')
    expect(result.image.message).toContain('invalid image_url format')
    expect(result.tools.status).toBe('unknown')
    expect(result.tools.message).toContain('invalid tool schema specification')
  })
})
