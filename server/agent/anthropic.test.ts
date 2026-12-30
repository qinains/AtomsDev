import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { AgentEvent } from '../../shared.js'
import { anthropicProvider } from './anthropic.js'
import { AgentError } from './errors.js'
import { HistoryRejected, type Message } from './provider.js'

const provider = anthropicProvider({ baseURL: 'https://provider.invalid/v1/', apiKey: 'fixture-only', model: 'test-model' })
const request = {
  messages: [{ role: 'user', content: 'Build' }] as Message[],
  maxTokens: 2000, tools: [], emit: () => {}, signal: new AbortController().signal,
}
const start = { type: 'message_start', message: { usage: {
  input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: 7, cache_read_input_tokens: 33,
} } }
const stop = { type: 'message_stop' }
const finish = (stop_reason: string, output_tokens = 20) =>
  ({ type: 'message_delta', delta: { stop_reason }, usage: { output_tokens } })
const open = (index: number, content_block: unknown) => ({ type: 'content_block_start', index, content_block })
const delta = (index: number, delta: unknown) => ({ type: 'content_block_delta', index, delta })
const close = (index: number) => ({ type: 'content_block_stop', index })
const tool = (id: string, name = 'inspect') => ({ type: 'tool_use', id, name, input: {} })
const fragment = (index: number, partial_json: unknown) => delta(index, { type: 'input_json_delta', partial_json })

function fake(t: TestContext, fetch: typeof globalThis.fetch) {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  globalThis.fetch = fetch
}

function sse(...rows: { type: string; [key: string]: unknown }[]) {
  const bytes = new TextEncoder().encode(rows.map(row => 'event: ' + row.type + '\r\ndata: ' + JSON.stringify(row) + '\r\n\r\n').join(''))
  return new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 5) controller.enqueue(bytes.slice(i, i + 5))
      controller.close()
    },
  }))
}

test('Messages projects user data URLs to ordered native base64 image sources before the text', async t => {
  const images = ['data:image/png;base64,QQ==', 'data:image/jpeg;base64,Qg==']
  fake(t, async (_, init) => {
    assert.deepEqual(JSON.parse(String(init?.body)).messages, [{ role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QQ==' } },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'Qg==' } },
      { type: 'text', text: 'Use these' },
    ] }])
    return sse(start, finish('end_turn'), stop)
  })
  await provider.complete({ ...request, messages: [{ role: 'user', content: 'Use these', images }] })
})

test('Messages request uses top-level system, native schema and one user message for all tool results', async t => {
  const messages: Message[] = [
    { role: 'system', content: 'System' }, { role: 'user', content: 'Build' },
    { role: 'assistant', content: 'Inspecting', tool_calls: [
      { type: 'function', id: 'a', function: { name: 'read', arguments: '{"file":"app.js"}' } },
      { type: 'function', id: 'b', function: { name: 'read', arguments: '{}' } },
    ] },
    { role: 'tool', tool_call_id: 'a', content: 'Code' },
    { role: 'tool', tool_call_id: 'b', content: 'Tool error: file not found' },
    { role: 'user', content: 'Continue' },
  ]
  const schema = { type: 'object', properties: { file: { type: 'string' } } }
  fake(t, async (url, init) => {
    assert.equal(url, 'https://provider.invalid/v1/messages')
    assert.equal(init?.signal, request.signal)
    assert.equal(init?.redirect, 'error')
    const headers = new Headers(init?.headers)
    assert.equal(headers.get('x-api-key'), 'fixture-only')
    assert.equal(headers.get('anthropic-version'), '2023-06-01')
    assert.equal(headers.has('Authorization'), false)
    assert.deepEqual(JSON.parse(String(init?.body)), {
      model: 'test-model', system: 'System', max_tokens: 2000, stream: true,
      tools: [{ name: 'read', description: 'Read files', input_schema: schema }],
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Build' }] },
        { role: 'assistant', content: [
          { type: 'text', text: 'Inspecting' },
          { type: 'tool_use', id: 'a', name: 'read', input: { file: 'app.js' } },
          { type: 'tool_use', id: 'b', name: 'read', input: {} },
        ] },
        { role: 'user', content: [
          { type: 'tool_result', tool_use_id: 'a', content: 'Code' },
          { type: 'tool_result', tool_use_id: 'b', content: 'Tool error: file not found', is_error: true },
          { type: 'text', text: 'Continue' },
        ] },
      ],
    })
    return sse(start, open(0, { type: 'text', text: 'Done' }), close(0), finish('end_turn'), stop)
  })
  const result = await provider.complete({ ...request, messages, tools: [{ name: 'read', description: 'Read files', parameters: schema }] })
  assert.equal(result.text, 'Done')
  assert.deepEqual(result.calls, [])
})

test('native SSE joins UTF-8 fragments with non-tool indexes, skips private blocks and counts cumulative usage once', async t => {
  fake(t, async () => sse(
    start, { type: 'ping' }, { type: 'gateway_metadata', text: 'private' },
    open(0, { type: 'thinking' }), delta(0, { type: 'thinking_delta', thinking: 'private' }), close(0),
    open(1, { type: 'text', text: '' }), delta(1, { type: 'text_delta', text: '开始' }),
    delta(1, { type: 'citations_delta', citation: { cited_text: 'private' } }), close(1),
    open(2, tool('a')), close(2),
    open(3, tool('b', 'save_project')), fragment(3, ''), fragment(3, '{"plan":["构建"],'),
    fragment(3, '"reply":"完成"}'), close(3),
    { type: 'message_delta', delta: {}, usage: { output_tokens: 12 } }, finish('tool_use'), stop,
  ))
  const events: AgentEvent[] = []
  const result = await provider.complete({ ...request, emit: event => events.push(event) })
  assert.equal(result.text, '开始')
  assert.equal(result.tokens, 20)
  assert.deepEqual(result.calls, [
    { type: 'function', id: 'a', function: { name: 'inspect', arguments: '{}' } },
    { type: 'function', id: 'b', function: { name: 'save_project', arguments: '{"plan":["构建"],"reply":"完成"}' } },
  ])
  assert.deepEqual(events, [
    { type: 'delta', text: '开始' }, { type: 'plan', tasks: ['构建'] },
    { type: 'usage', input: 50, output: 20, cached: 33 },
  ])
})

test('truncated JSON is reported to the host without pretending the tool call is complete', async t => {
  fake(t, async () => sse(start, open(0, tool('a')), fragment(0, '{"incomplete":'), close(0), finish('max_tokens', 2000), stop))
  const result = await provider.complete(request)
  assert.equal(result.truncated, true)
  assert.equal(result.tokens, 2000)
})

test('Messages accepts gateways with initial tool inputs and no cache counters, but never permits untyped events', async t => {
  const events: AgentEvent[] = []
  let response = sse(
    { type: 'message_start', message: { usage: { input_tokens: 7 } } },
    open(0, { type: 'text' }), delta(0, { type: 'text_delta', text: 'Read' }), close(0),
    open(1, { ...tool('a'), input: { file: 'app.js' } }), close(1),
    open(2, { type: 'tool_use', id: 'b', name: 'inspect' }), close(2),
    finish('tool_use'), stop,
  )
  fake(t, async () => response)
  const turn = await provider.complete({ ...request, emit: event => events.push(event) })
  assert.equal(turn.text, 'Read')
  assert.deepEqual(turn.calls.map(c => JSON.parse(c.function.arguments)), [{ file: 'app.js' }, {}])
  assert.deepEqual(events.at(-1), { type: 'usage', input: 7, output: 20, cached: undefined })
  response = new Response('data: {"message":"invalid"}\n\n')
  await assert.rejects(provider.complete(request), e => e instanceof AgentError && e.code === 'malformed')
})

test('incomplete streams, refusals and overloaded errors fail closed without leaking provider text', async t => {
  let response: Response
  fake(t, async () => response)
  for (const body of [
    sse(start, finish('end_turn')),
    sse(start, finish('refusal'), stop),
    sse(start, { type: 'error', error: { message: 'private' } }),
  ]) {
    response = body
    await assert.rejects(provider.complete(request),
      e => e instanceof AgentError && e.code === 'stream' && !e.message.includes('private'))
  }
  response = new Response('messages[1] tool_use_id mismatch', { status: 400 })
  await assert.rejects(provider.complete(request), HistoryRejected)
  response = new Response('private: bad key', { status: 401 })
  await assert.rejects(provider.complete(request), e => e instanceof AgentError &&
    e.code === 'provider' && e.status === 401 && !e.message.includes('private'))
})

test('malformed tool IDs, overlapping blocks and fragment types never produce runnable calls', async t => {
  let response: Response
  fake(t, async () => response)
  for (const parts of [
    [open(0, tool('')), close(0)],
    [open(0, tool('a')), fragment(1, '{}'), close(0)],
    [open(0, tool('a')), fragment(0, {}), close(0)],
    [open(0, tool('a')), open(1, tool('b')), close(1)],
    [open(0, tool('a')), close(0), open(1, tool('a')), close(1)],
    Array.from({ length: 9 }, (_, i) => [open(i, tool(String(i))), close(i)]).flat(),
  ]) {
    response = sse(start, ...parts, finish('tool_use'), stop)
    await assert.rejects(provider.complete(request), e => e instanceof AgentError && e.code === 'malformed')
  }
})

test('pre-aborted requests never perform transport work', async t => {
  fake(t, async () => assert.fail('Unexpected provider request'))
  const reason = new Error('test cancellation')
  await assert.rejects(provider.complete({ ...request, signal: AbortSignal.abort(reason) }), e => e === reason)
})

test('Messages rejects invalid replay arguments and non-inline image sources before transmission', async t => {
  let requests = 0
  fake(t, async () => { requests++; return sse(start, finish('end_turn'), stop) })
  const messages: Message[] = [
    { role: 'user', content: 'Use this', images: ['https://fixture.invalid/private'] },
    ...['{"private":', 'null', '[]'].map(args => ({
      role: 'assistant' as const, content: '', tool_calls: [
        { type: 'function' as const, id: 'tool', function: { name: 'read_files', arguments: args } },
      ],
    })),
  ]
  for (const row of messages) {
    await assert.rejects(provider.complete({ ...request, messages: [row] }),
      e => e instanceof AgentError && e.code === 'malformed' && !e.message.includes('private'))
  }
  assert.equal(requests, 0)
})

test('Messages never treats broken block boundaries or mismatched private deltas as application text', async t => {
  let body: Response
  fake(t, async () => body)
  const text = open(0, { type: 'text', text: '' })
  const secret = { type: 'thinking_delta', thinking: 'private' }
  const events: AgentEvent[] = []
  for (const parts of [
    [text], [start, start], [start, text, close(1)], [start, text, finish('end_turn')],
    [start, text, delta(0, secret)], [start, open(0, { type: 'thinking' }), delta(0, { type: 'text_delta', text: 'private' })],
    [start, open(0, { type: 'text', text: { content: 'private' } })],
  ]) {
    body = sse(...parts, stop)
    await assert.rejects(provider.complete({ ...request, emit: event => events.push(event) }),
      e => e instanceof AgentError && e.code === 'malformed')
  }
  assert.deepEqual(events, [])
})

test('configured user agent is passed through; only DeepSeek Flash on its own endpoint gets thinking disabled', async t => {
  const config = {
    apiKey: 'fixture-only', model: 'deepseek-flash', headers: { 'User-Agent': 'AtomsDev/1.0' },
  }
  fake(t, async (url, init) => {
    const body = JSON.parse(String(init?.body))
    assert.equal(new Headers(init?.headers).get('User-Agent'), 'AtomsDev/1.0')
    if (new URL(String(url)).hostname === 'api.deepseek.com') {
      assert.equal(url, 'https://api.deepseek.com/anthropic/v1/messages')
      assert.deepEqual(body.thinking, { type: 'disabled' })
    } else assert.equal(body.thinking, undefined)
    return sse(start, finish('end_turn'), stop)
  })
  for (const baseURL of ['https://api.deepseek.com/anthropic/v1', 'https://api.deepseek.com.example.invalid/v1']) {
    await anthropicProvider({ ...config, baseURL }).complete(request)
  }
})

test('native private blocks round-trip only on exact retained batches, never in events or completion', async t => {
  const native = anthropicProvider({ baseURL: 'https://provider.invalid/v1', apiKey: 'fixture-only', model: 'test-model' })
  const requests: string[] = []
  fake(t, async (_, init) => {
    requests.push(String(init?.body))
    if (requests.length > 1) return sse(start, finish('end_turn'), stop)
    return sse(start,
      open(0, { type: 'thinking', thinking: '' }),
      delta(0, { type: 'thinking_delta', thinking: 'fixture-private' }),
      delta(0, { type: 'signature_delta', signature: 'fixture-signature' }), close(0),
      open(1, { type: 'text', text: '' }), delta(1, { type: 'text_delta', text: 'Read' }), close(1),
      open(2, tool('a')), fragment(2, '{"n":1}'), close(2),
      open(3, { type: 'redacted_thinking', data: 'fixture-opaque' }), close(3),
      open(4, tool('b')), close(4), finish('tool_use'), stop,
    )
  })
  const events: AgentEvent[] = []
  const result = await native.complete({ ...request, emit: event => events.push(event) })
  assert.doesNotMatch(JSON.stringify({ result, events }), /fixture-/)
  for (const content of [result.text, 'Revised']) {
    await native.complete({ ...request, messages: [
      ...request.messages,
      { role: 'assistant', content, tool_calls: structuredClone(result.calls) },
      { role: 'tool', tool_call_id: 'a', content: 'ok' },
      { role: 'tool', tool_call_id: 'b', content: 'ok' },
    ] })
  }
  assert.deepEqual(JSON.parse(requests[1]).messages[1].content, [
    { type: 'thinking', thinking: 'fixture-private', signature: 'fixture-signature' },
    { type: 'text', text: 'Read' },
    { ...tool('a'), input: { n: 1 } },
    { type: 'redacted_thinking', data: 'fixture-opaque' },
    tool('b'),
  ])
  assert.doesNotMatch(requests[2], /fixture-/)
})
