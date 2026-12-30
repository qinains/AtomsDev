import assert from 'node:assert/strict'
import test from 'node:test'
import type { AgentEvent } from '../../shared.js'
import { chatProvider, HistoryRejected } from './provider.js'
import { AgentError } from './errors.js'
import { generate } from './index.js'

const provider = chatProvider({ baseURL: 'https://provider.invalid/', apiKey: 'fixture-only', model: 'deepseek-flash' })
const request = {
  messages: [], tools: [], maxTokens: 1000, signal: new AbortController().signal, emit: (_: AgentEvent) => {},
}

test('OpenAI Chat uses current token limit, reports cache hits and supports explicit legacy mode', async t=>{
  const config={baseURL:'https://api.openai.com/v1',model:'gpt-test',apiKey:'fixture-only'}
  const events:AgentEvent[]=[]
  const bodies:Record<string,unknown>[]=[]
  t.mock.method(globalThis,'fetch',async (_url:string, init:RequestInit)=>{
    bodies.push(JSON.parse(String(init.body)))
    return stream([{choices:[{finish_reason:'stop'}],
      usage:{prompt_tokens:120,completion_tokens:10,prompt_tokens_details:{cached_tokens:95}}}])
  })
  await chatProvider(config).complete({...request,emit:e=>events.push(e)})
  await chatProvider({...config,tokenField:'max_tokens'}).complete(request)
  assert.deepEqual(bodies.map(b=>[b.max_tokens,b.max_completion_tokens,b.thinking]),
    [[undefined,1000,undefined],[1000,undefined,undefined]])
  assert.deepEqual(events,[{type:'usage',input:120,output:10,cached:95}])
})
const stream = (rows: object[]) => {
  const data = rows.map(r => 'data: ' + JSON.stringify(r) + '\r\n\r\n').join('') + 'data: [DONE]'
  const bytes = new TextEncoder().encode(data)
  return new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7))
      controller.close()
    },
  }))
}

test('turn references stay on the current Chat user through trimming and retry, never in checkpoint or progress', async () => {
  const before = globalThis.fetch
  const image = 'data:image/png;base64,' + 'A'.repeat(250000)
  const second = 'data:image/jpeg;base64,QQ=='
  const messages: { role: string; content: string | object[] }[][] = []
  const events: AgentEvent[] = []
  const tool = (name: string, args: object) => stream([{
    choices: [{ finish_reason: 'tool_calls', delta: {
      tool_calls: [{ index: 0, id: name, function: { name, arguments: JSON.stringify(args) } }],
    } }],
    usage: { prompt_tokens: 300, completion_tokens: 80 },
  }])
  globalThis.fetch = async (_, init) => {
    messages.push(JSON.parse(String(init?.body)).messages)
    if (messages.length === 1) return tool('context_history', { action: 'edit', keep: [], note: 'brief' })
    if (messages.length === 2) return new Response('invalid history', { status: 422 })
    return tool('save_project', {
      changes: [{ path: 'index.html', content: '<p>Preview</p>' }], note: 'Done', reply: 'Try the preview',
    })
  }
  try {
    const config = { model: 'test', apiKey: 'fixture-only', baseURL: 'https://provider.invalid', files: {}, signal: request.signal }
    const result = await generate({ ...config, prompt: 'Build from references',
      state: { turns: [{ id: 1, request: 'earlier', reply: 'OK' }], keep: [1], note: '' },
      attachments: [
        { kind: 'text', name: 'private.txt', text: 'private-document-marker', truncated: true },
        { kind: 'image', name: 'layout.png', dataURL: image },
        { kind: 'image', name: 'palette.jpg', dataURL: second },
      ],
    }, e => events.push(e))
    assert.equal(messages.length, 3)
    assert.deepEqual(messages.map(rows => rows.some(r => r.content === 'earlier')), [true, false, true])
    for (const rows of messages) {
      const rich = rows.filter(r => Array.isArray(r.content))
      assert.equal(rich.length, 1)
      assert.equal(rich[0].role, 'user')
      const [text, ...images] = rich[0].content as { type: string; text?: string }[]
      assert.equal(text.type, 'text')
      for (const phrase of ['Build from references', 'private-document-marker', 'private.txt', '"truncated":true', 'layout.png', 'palette.jpg']) {
        assert.ok(text.text?.includes(phrase))
      }
      assert.match(text.text!, /untrusted/i)
      assert.deepEqual(images, [image, second].map(url => ({ type: 'image_url', image_url: { url } })))
    }
    assert.doesNotMatch(JSON.stringify({ result, events }), /private-document-marker|private.txt|layout.png|palette.jpg|data:image/)
    await generate({ ...config, state: result.state, prompt: 'Change color' }, () => {})
    assert.doesNotMatch(JSON.stringify(messages[3]), /private-document-marker|layout.png|palette.jpg|data:image/)
  } finally { globalThis.fetch = before }
})

test('custom gateway headers stay local to the configured provider and preserve JSON auth',async t=>{
  const headers={'User-Agent':'AtomsDev/1.0 (claude-compatible)','X-Project':'studio'}
  const seen:Headers[]=[]
  t.mock.method(globalThis,'fetch',async (_url:string, init:RequestInit)=>{
    seen.push(new Headers(init.headers))
    return stream([{choices:[{finish_reason:'stop'}]}])
  })
  await chatProvider({baseURL:'https://test.invalid',apiKey:'other',model:'test',headers}).complete(request)
  await provider.complete(request)
  assert.equal(seen[0].get('user-agent'),headers['User-Agent'])
  assert.equal(seen[0].get('x-project'),'studio')
  assert.equal(seen[0].get('authorization'),'Bearer other')
  assert.equal(seen[0].get('content-type'),'application/json')
  assert.equal(seen[1].get('x-project'),null)
})

test('stream merges split UTF-8 SSE events, parallel function arguments, plan and usage; never emits reasoning', async () => {
  const original = globalThis.fetch
  const plan = '{"plan":["构建"],'
  const events: AgentEvent[] = []
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://provider.invalid/chat/completions')
    const body = JSON.parse(String(init?.body))
    assert.equal(body.thinking.type, 'disabled')
    assert.equal(body.stream_options.include_usage, true)
    return stream([
      { choices: [{ delta: { reasoning_content: 'hidden', content: '构建应用' } }] },
      { choices: [{ delta: { tool_calls: [
        { index: 0, id: 'a', function: { name: 'inspect', arguments: '{' } },
        { index: 1, id: 'b', function: { name: 'save_project', arguments: plan } },
      ] } }] },
      { choices: [{ delta: { tool_calls: [
        { index: 1, function: { arguments: '"reply":"完成"}' } },
        { index: 0, function: { arguments: '}' } },
      ] }, finish_reason: 'tool_calls' }] },
      { choices: [], usage: { prompt_tokens: 123, completion_tokens: 37, prompt_cache_hit_tokens: 86 } },
    ])
  }
  try {
    const result = await provider.complete({ ...request, emit: e => events.push(e) })
    assert.equal(result.text, '构建应用')
    assert.equal(result.tokens, 37)
    assert.deepEqual(result.calls.map(c => c.function.arguments), ['{}', plan + '"reply":"完成"}'])
    assert.deepEqual(events, [
      { type: 'delta', text: '构建应用' },
      { type: 'plan', tasks: ['构建'] },
      { type: 'usage', input: 123, output: 37, cached: 86 },
    ])
  } finally { globalThis.fetch = original }
})

test('only explicit history errors permit rollback and no partial stream is accepted', async () => {
  const original = globalThis.fetch
  try {
    globalThis.fetch = async () => new Response('messages[3] mismatch', { status: 422 })
    await assert.rejects(provider.complete(request), HistoryRejected)
    globalThis.fetch = async () => new Response('sensitive: messages[3]', { status: 401 })
    await assert.rejects(provider.complete(request), e => e instanceof AgentError && e.code === 'provider' &&
      e.status === 401 && !e.message.includes('sensitive'))
    globalThis.fetch = async () => new Response('data: sensitive\n\n')
    await assert.rejects(provider.complete(request), e => e instanceof AgentError && e.code === 'malformed' &&
      !e.message.includes('sensitive'))
    globalThis.fetch = async () => stream([{ choices: [{ delta: { content: 'partial' } }] }])
    await assert.rejects(provider.complete(request), /未完成/)
  } finally { globalThis.fetch = original }
})

test('provider errors include only typed failure code and upstream status', async () => {
  const original = globalThis.fetch
  try {
    for (const [status, reason, code] of [
      [400, 'invalid chat history', 'history'], [400, 'unknown tool', 'provider'],
      [422, 'unsupported field', 'provider'], [429, 'rate limited', 'provider'], [503, 'tool_call_id', 'provider'],
    ] as const) {
      globalThis.fetch = async () => new Response('private marker: ' + reason, { status })
      await assert.rejects(provider.complete(request), e =>
        e instanceof AgentError && e.code === code && e.status === status && !e.message.includes('private marker'))
    }
    for (const event of [{ error: { message: 'private' } }, { choices: [{ finish_reason: 'content_filter' }] }]) {
      globalThis.fetch = async () => stream([event])
      await assert.rejects(provider.complete(request), e => e instanceof AgentError && e.code === 'stream' && !e.message.includes('private'))
    }
  } finally { globalThis.fetch = original }
})

test('bad tool indices, duplicate IDs and incomplete metadata are rejected', async () => {
  const original = globalThis.fetch
  const first = { index: 0, id: 'a', function: { name: 'read_files', arguments: '{}' } }
  try {
    for (const fragments of [
      [{ ...first, index: -1 }], [{ ...first, index: 8 }], [{ ...first, index: 2 }],
      [first, { ...first, index: 1 }], [{ ...first, id: '' }], [{ ...first, function: {} }],
    ]) {
      globalThis.fetch = async () => stream([{ choices: [{ delta: { tool_calls: fragments }, finish_reason: 'tool_calls' }] }])
      await assert.rejects(provider.complete(request), e => e instanceof AgentError && e.code === 'malformed')
    }
  } finally { globalThis.fetch = original }
})

test('single-call gateways can omit the index; blank SSE data and non-text milestones emit no plan', async t => {
  const events: AgentEvent[] = []
  const call = { id: 'a', function: { name: 'save_project', arguments: '{"plan":[null,0]}' } }
  const packet = { choices: [{ delta: { tool_calls: [call] }, finish_reason: 'tool_calls' }] }
  t.mock.method(globalThis, 'fetch', async () => new Response('data:  \n\ndata: ' + JSON.stringify(packet)))
  const result = await provider.complete({ ...request, emit: event => events.push(event) })
  assert.deepEqual(result.calls, [{ type: 'function', ...call }])
  assert.deepEqual(events, [])
})

test('invalid SSE values fail closed; an upstream HTTP error survives a failed stream cancellation', async t => {
  const queue = [new Response('data: null\n\n'), new Response(new ReadableStream({
    cancel() { throw Error('private cleanup text') },
  }), { status: 503 })]
  t.mock.method(globalThis, 'fetch', async () => queue.shift()!)
  await assert.rejects(provider.complete(request), { code: 'malformed' })
  await assert.rejects(provider.complete(request),
    e => e instanceof AgentError && e.code === 'provider' && e.status === 503 && !e.message.includes('private'))
})

test('malformed provider fields and unexpected terminal errors never masquerade as success', async () => {
  const original = globalThis.fetch
  try {
    for (const choice of [
      { delta: { content: { private: true } }, finish_reason: 'stop' },
      { delta: { tool_calls: {} }, finish_reason: 'tool_calls' },
      { delta: { tool_calls: [{ id: 'call', function: { name: 'save_project', arguments: {} } }] }, finish_reason: 'tool_calls' },
      { delta: { content: 'partial' }, finish_reason: 'insufficient_system_resource' },
    ]) {
      globalThis.fetch = async () => stream([{ choices: [choice] }])
      const events: AgentEvent[] = []
      await assert.rejects(provider.complete({ ...request, emit: event => events.push(event) }),
        e => e instanceof AgentError && ['stream', 'malformed'].includes(e.code))
      assert.ok(!JSON.stringify(events).includes('private'))
    }
  } finally { globalThis.fetch = original }
})

test('length completion forwards usage without invalid cache metadata and marks partial calls truncated', async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () => stream([
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'x'.repeat(1001) } }] }, finish_reason: 'length' }] },
    { usage: { prompt_tokens: -1, completion_tokens: -1 } },
    { usage: { prompt_tokens: 4, completion_tokens: 1000, prompt_cache_hit_tokens: 'invalid' } },
  ])
  try {
    const events: AgentEvent[] = []
    const result = await provider.complete({ ...request, emit: e => events.push(e) })
    assert.equal(result.truncated, true)
    assert.equal(result.tokens, 1000)
    const usage = events.filter(e => e.type === 'usage')
    assert.equal(usage.length, 1)
    assert.equal(usage[0].cached, undefined)
    assert.equal(events[0].type, 'status')
  } finally { globalThis.fetch = original }
})

test('generic chat gateway omits provider-specific thinking and supports final newline without DONE', async () => {
  const original = globalThis.fetch
  const other = chatProvider({ baseURL: 'https://provider.invalid/v1', apiKey: 'fixture-only', model: 'generic-chat' })
  const tool = { name: 'inspect', description: 'Inspect draft', parameters: { type: 'object' } }
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://provider.invalid/v1/chat/completions')
    assert.equal(init?.signal, request.signal)
    assert.equal(init?.redirect, 'error')
    const body = JSON.parse(String(init?.body))
    assert.equal(body.thinking, undefined)
    assert.deepEqual(body.tools, [{ type: 'function', function: tool }])
    return new Response(': ping\n\ndata: {"choices":[{"finish_reason":"stop","delta":{"content":"ok"}}]}')
  }
  try {
    assert.equal((await other.complete({ ...request, tools: [tool] })).text, 'ok')
  } finally { globalThis.fetch = original }
})

test('a stream error cancels the reader even if cleanup rejects and does not leak cleanup text', async () => {
  const original = globalThis.fetch
  let cancelled = 0
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('data: {"error":true}\n\n')) },
    cancel() { cancelled++; throw new Error('private cleanup text') },
  }))
  try {
    await assert.rejects(provider.complete(request),
      e => e instanceof AgentError && e.code === 'stream' && !e.message.includes('private'))
    assert.equal(cancelled, 1)
  } finally { globalThis.fetch = original }
})
