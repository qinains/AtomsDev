import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AgentError } from './errors.js'
import { WorkingHistory } from './history.js'
import type { Emit, Message, Provider } from './provider.js'
import { responsesProvider } from './responses.js'

const config = { baseURL: 'https://provider.invalid/v1/', apiKey: 'fixture-only', model: 'fixture-model' }
const input: Parameters<Provider['complete']>[0] = {
  messages: [{ role: 'system', content: 'build' }, { role: 'user', content: 'edit' }],
  tools: [{ name: 'read_files', description: 'Read files', parameters: { type: 'object' } }],
  signal: new AbortController().signal, maxTokens: 4096, emit: () => {},
}
const call = (id: string, name: string, args = '{}') =>
  ({ type: 'function_call', id: 'fc_' + id, call_id: 'call_' + id, name, arguments: args })
const completed = (output: unknown) => ({ type: 'response.completed', response: {
  status: 'completed', output,
  usage: { input_tokens: 300, input_tokens_details: { cached_tokens: 64 }, output_tokens: 72 },
} })

function sse(events: object[]) {
  const rows = events.map(event => 'event: test\r\ndata: ' + JSON.stringify(event) + '\r\n\r\n')
  const bytes = new TextEncoder().encode(rows.join(''))
  return new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 13) controller.enqueue(bytes.slice(i, i + 13))
      controller.close()
    },
  }))
}

type RequestBody = { model: string; store: boolean; stream: boolean; max_output_tokens: number; tools: object[]; input: object[] }

async function mock(responses: Response[], run: (requests: RequestBody[]) => Promise<void>) {
  const previous = globalThis.fetch
  const requests: RequestBody[] = []
  globalThis.fetch = async (url, init) => {
    assert.equal(url, config.baseURL + 'responses')
    assert.equal(init?.method, 'POST')
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.signal, input.signal)
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-only')
    requests.push(JSON.parse(String(init?.body)))
    return responses.shift()!
  }
  try { await run(requests) }
  finally { globalThis.fetch = previous }
}

test('Responses streams interleaved calls and replays encrypted reasoning with exactly its batch', async () => {
  const opaque = { type: 'reasoning', id: 'rs_01', summary: [], encrypted_content: 'encrypted-private' }
  const text = { type: 'message', id: 'msg_01', role: 'assistant', phase: 'commentary',
    content: [{ type: 'output_text', text: '准备', annotations: [] }] }
  const a = call('a', 'read_files', '{"paths":["index.html"]}')
  const b = call('b', 'search_files', '{"query":"日期"}')
  const output = [opaque, text, a, b]
  const first = sse([
    { type: 'response.created' },
    { type: 'response.reasoning_summary_text.delta', delta: 'hidden' },
    { type: 'response.output_item.done', output_index: 0, item: opaque },
    { type: 'response.output_text.delta', delta: '准' },
    { type: 'response.output_text.delta', delta: '备' },
    { type: 'response.output_item.added', output_index: 2, item: { ...a, arguments: '' } },
    { type: 'response.output_item.added', output_index: 3, item: { ...b, arguments: '' } },
    { type: 'response.function_call_arguments.delta', output_index: 3, delta: b.arguments },
    { type: 'response.function_call_arguments.delta', output_index: 2, delta: a.arguments },
    { type: 'response.function_call_arguments.done', output_index: 2, arguments: a.arguments },
    { type: 'response.output_item.done', output_index: 2, item: a },
    completed(output),
  ])
  await mock([first, sse([completed([])]), sse([completed([])])], async requests => {
    const provider = responsesProvider(config)
    const events: Parameters<Emit>[0][] = []
    const turn = await provider.complete({ ...input, emit: e => events.push(e) })
    assert.equal(turn.tokens, 72)
    assert.equal(turn.text, '准备')
    assert.deepEqual(turn.calls.map(c => [c.id, c.function.arguments]), [['call_a', a.arguments], ['call_b', b.arguments]])
    assert.deepEqual(events, [
      { type: 'delta', text: '准' }, { type: 'delta', text: '备' },
      { type: 'usage', input: 300, output: 72, cached: 64 },
    ])
    assert.equal(requests[0].model, config.model)
    assert.equal(requests[0].store, false)
    assert.equal(requests[0].stream, true)
    assert.equal(requests[0].max_output_tokens, 4096)
    assert.deepEqual(requests[0].tools, [{ ...input.tools[0], type: 'function', strict: false }])
    const history = new WorkingHistory(undefined, () => {})
    history.append(turn.text, turn.calls, ['first', 'second'])
    await provider.complete({ ...input, messages: history.messages('build', 'edit') })
    assert.deepEqual(requests[1].input.slice(-6), [...output,
      { type: 'function_call_output', call_id: 'call_a', output: 'first' },
      { type: 'function_call_output', call_id: 'call_b', output: 'second' },
    ])
    assert.ok(!JSON.stringify(history.checkpoint('edit', 'done')).includes('encrypted-private'))
    assert.ok(!JSON.stringify(turn).includes('encrypted-private'))
    history.select([], 'done')
    await provider.complete({ ...input, messages: history.messages('build', 'edit') })
    assert.ok(!JSON.stringify(requests[2]).includes('encrypted-private'))
    assert.ok(!JSON.stringify(requests[2]).includes('call_a'))
  })
})

test('Responses handles projected prior calls and partial argument streams with plan progress', async () => {
  const prior: Message[] = [...input.messages,
    { role: 'assistant', content: '', tool_calls: [{ type: 'function', id: 'call_1', function: { name: 'inspect', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: 'ready' },
  ]
  const start = '{"plan":["布局"],'
  const end = '"css":"' + 'x'.repeat(1024) + '"}'
  await mock([sse([
    { type: 'response.output_item.done', output_index: 1, item: call('next', 'inspect') },
    { type: 'response.output_item.added', output_index: 0, item: call('out', 'save_project', '') },
    { type: 'response.function_call_arguments.delta', output_index: 0, delta: start },
    { type: 'response.function_call_arguments.delta', output_index: 0, delta: end },
    { type: 'response.completed', response: { status: 'completed' } },
  ])], async requests => {
    const events: Parameters<Emit>[0][] = []
    const result = await responsesProvider(config).complete({ ...input, messages: prior, emit: e => events.push(e) })
    assert.deepEqual(events[0], { type: 'plan', tasks: ['布局'] })
    assert.ok(events.some(e => e.type === 'status'))
    assert.equal(result.calls[0].function.arguments, start + end)
    assert.deepEqual(result.calls.map(c => c.id), ['call_out', 'call_next'])
    assert.deepEqual(requests[0].input.slice(-2), [
      { type: 'function_call', call_id: 'call_1', name: 'inspect', arguments: '{}' },
      { type: 'function_call_output', call_id: 'call_1', output: 'ready' },
    ])
  })
})

test('Responses truncation accounts for usage but never executes partial output', async () => {
  await mock([sse([{ type: 'response.incomplete', response: {
    incomplete_details: { reason: 'max_output_tokens' }, output: [call('a', 'save_project', '{')],
    usage: { input_tokens: 12, output_tokens: 4096 },
  } }])], async () => {
    const result = await responsesProvider(config).complete(input)
    assert.equal(result.truncated, true)
    assert.equal(result.tokens, 4096)
    assert.deepEqual(result.calls, [])
  })
})

test('a late function name resolves only from the completed snapshot, not inferred from a fragment', async () => {
  const expected = call('a', 'inspect', '{"count":2}')
  await mock([sse([
    { type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', id: expected.id } },
    { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"count":' },
    completed([expected]),
  ])], async () => {
    const result = await responsesProvider(config).complete(input)
    assert.deepEqual(result.calls, [{ type: 'function', id: 'call_a', function: { name: 'inspect', arguments: expected.arguments } }])
  })
})

test('Responses accepts terminal snapshot-only gateways without emitting reasoning or duplicate text', async () => {
  const response = completed([
    { type: 'reasoning', id: 'opaque', summary: [{ type: 'summary_text', text: 'hidden' }] },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hello' }, { type: 'annotation', text: 'hidden' }] },
    call('new', 'inspect'),
  ])
  await mock([sse([response])], async () => {
    const sent: Parameters<Emit>[0][] = []
    const result = await responsesProvider(config).complete({ ...input, emit: event => sent.push(event) })
    assert.equal(result.text, 'Hello')
    assert.deepEqual(sent.filter(e => e.type === 'delta'), [{ type: 'delta', text: 'Hello' }])
    assert.equal(result.calls[0].id, 'call_new')
  })
})

test('Responses pre-abort does not start a request', async () => {
  await mock([], async requests => {
    await assert.rejects(responsesProvider(config).complete({ ...input, signal: AbortSignal.abort() }), /aborted/i)
    assert.equal(requests.length, 0)
  })
})

test('Responses does not attach stale encrypted reasoning when the same call ID has revised arguments', async () => {
  const item = call('inspect', 'read_files', '{"paths":["index.html"]}')
  const opaque = { type: 'reasoning', id: 'rs_hidden', encrypted_content: 'private-reasoning' }
  const text = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Read' }] }
  await mock([sse([completed([opaque, text, item])]), sse([completed([])])], async requests => {
    const provider = responsesProvider(config)
    const result = await provider.complete(input)
    const args = '{"paths":["app.js"]}'
    result.calls[0].function.arguments = args
    await provider.complete({ ...input, messages: [
      ...input.messages,
      { role: 'assistant', content: result.text, tool_calls: result.calls },
      { role: 'tool', tool_call_id: item.call_id, content: 'app.js' },
    ] })
    assert.deepEqual(requests[1].input, [...input.messages,
      { role: 'assistant', content: 'Read' },
      { type: 'function_call', call_id: item.call_id, name: item.name, arguments: args },
      { type: 'function_call_output', call_id: item.call_id, output: 'app.js' },
    ])
  })
})

test('Responses maps user images to native input_image blocks only on the owning request', async () => {
  const images = ['data:image/jpeg;base64,QQ==', 'data:image/png;base64,Qg==']
  await mock([sse([completed([])])], async requests => {
    const messages: Message[] = [...input.messages, { role: 'user', content: 'Use these', images }]
    await responsesProvider(config).complete({ ...input, messages })
    assert.deepEqual(requests[0].input, [...input.messages, {
      role: 'user', content: [
        { type: 'input_text', text: 'Use these' },
        ...images.map(image_url => ({ type: 'input_image', image_url })),
      ],
    }])
  })
})

test('DeepSeek Responses uses non-thinking mode and custom headers without unsupported storage fields', async () => {
  const previous = globalThis.fetch
  const headers = { 'User-Agent': 'AtomsDev/1.0' }
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://api.deepseek.com/responses')
    assert.equal(new Headers(init?.headers).get('user-agent'), headers['User-Agent'])
    const body = JSON.parse(String(init?.body))
    assert.equal(body.model, 'deepseek-flash')
    assert.equal(body.include, undefined)
    assert.equal(body.store, undefined)
    assert.deepEqual(body.reasoning, { effort: 'none' })
    return sse([completed([call('ok', 'inspect')])])
  }
  try {
    const provider = responsesProvider({ ...config, headers, baseURL: 'https://api.deepseek.com', model: 'deepseek-flash' })
    const turn = await provider.complete(input)
    assert.equal(turn.calls[0].id, 'call_ok')
  } finally { globalThis.fetch = previous }
})

test('Responses failures, malformed batches and interrupted streams are typed and redacted', async () => {
  const a = call('a', 'read_files')
  for (const [response, code] of [
    [new Response('private', { status: 429 }), 'provider'],
    [new Response('No tool output found for function call private', { status: 400 }), 'history'],
    [sse([{ type: 'response.failed', response: { error: { message: 'private' } } }]), 'stream'],
    [sse([{ type: 'response.cancelled' }]), 'stream'],
    [sse([{ type: 'response.completed', response: { error: { message: 'private' }, output: [a] } }]), 'stream'],
    [sse([{ type: 'error', message: 'private' }]), 'stream'],
    [sse([{ type: 'response.incomplete', response: { incomplete_details: { reason: 'content_filter' } } }]), 'stream'],
    [sse([{ type: 'response.output_item.done', output_index: 0, item: a }]), 'stream'],
    [sse([{ type: 'response.completed', response: { status: 'failed' } }]), 'stream'],
    [sse([{ message: 'private' }, completed([a])]), 'malformed'],
    [sse([{ type: 'response.output_text.delta', delta: { raw: 'private' } }]), 'malformed'],
    [sse([{ type: 'response.output_item.added', output_index: -1, item: a }]), 'malformed'],
    [sse([{ type: 'response.function_call_arguments.delta', output_index: 1, delta: 'private' }]), 'malformed'],
    [sse([{ type: 'response.output_item.added', output_index: 0, item: a },
      { type: 'response.function_call_arguments.delta', output_index: 0, item_id: 'fc_wrong', delta: 'private' }]), 'malformed'],
    [sse([completed([a, a])]), 'malformed'],
    [sse([completed(null)]), 'malformed'],
    [sse([completed([{ ...a, call_id: '' }])]), 'malformed'],
    [sse([completed(Array.from({ length: 9 }, (_, i) => call(String(i), 'read_files')))]), 'malformed'],
  ] as const) {
    await mock([response], async () => {
      await assert.rejects(responsesProvider(config).complete(input),
        e => e instanceof AgentError && e.code === code && !e.message.includes('private'))
    })
  }
})
