import assert from 'node:assert/strict'
import test from 'node:test'
import type { AgentEvent } from '../../shared.js'
import { chatProvider, HistoryRejected } from './provider.js'

const provider = chatProvider({ baseURL: 'https://provider.invalid/', apiKey: 'fixture-only', model: 'deepseek-flash' })
const request = {
  messages: [], tools: [], maxTokens: 1000, signal: new AbortController().signal, emit: (_: AgentEvent) => {},
}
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
    await assert.rejects(provider.complete(request), e => e instanceof Error && !(e instanceof HistoryRejected) && !e.message.includes('sensitive'))
    globalThis.fetch = async () => stream([{ choices: [{ delta: { content: 'partial' } }] }])
    await assert.rejects(provider.complete(request), /未完成/)
  } finally { globalThis.fetch = original }
})
