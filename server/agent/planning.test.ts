import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AgentEvent, AgentInput } from '../../shared.js'
import { AgentError, generate } from './index.js'
import { planning } from './planning.js'
import type { Completion, Provider } from './provider.js'

const image = 'data:image/png;base64,QQ=='
const spec = 'do-not-copy-this-entire-document'
const input: AgentInput = {
  mode: 'plan', prompt: '做一个计时器', model: 'test', apiKey: '', baseURL: 'https://fixture.invalid',
  files: { 'index.html': '<p>Timer</p>' }, signal: new AbortController().signal,
  state: { turns: [{ id: 1, request: '绿色风格', reply: '已创建' }], keep: [1], note: '绿色' },
  attachments: [{ kind: 'text', name: 'notes.txt', text: spec }, { kind: 'image', name: 'page.png', dataURL: image }],
}
const call = (name: string, args: object, id = 'a') => ({
  id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) },
})
const batch = (...calls: Completion['calls']): Completion => ({ calls, text: '', tokens: 80 })
const proposal = batch(call('propose_plan', { steps: ['保留绿色布局', '增加开始和暂停按钮'] }))
const save = call('save_project', { changes: [{ path: 'index.html', content: '<p>Ready</p>' }], reply: '完成' })

function fixture(...responses: Completion[]) {
  const events: AgentEvent[] = []
  const requests: Parameters<Provider['complete']>[0][] = []
  const provider: Provider = {
    async complete(request) {
      requests.push(request)
      request.emit({ type: 'usage', input: 20, output: 80 })
      request.emit({ type: 'delta', text: 'irrelevant prose' })
      assert.ok(responses.length, 'unexpected extra generation')
      return responses.shift()!
    },
  }
  return { provider, requests, events, emit: (e: AgentEvent) => events.push(e) }
}

test('default planning exposes only the HTML read tool and plan proposal', () => {
  const tools=planning.tools()
  assert.deepEqual(tools.map(t=>t.name),['read_files','propose_plan'])
  assert.match(JSON.stringify(tools[0].parameters),/index\.html/)
})

test('planning uses project context, read-only tools and attachments without producing a version', async () => {
  const old = JSON.stringify(input)
  const f = fixture(batch(call('read_files', { paths: ['index.html'] })), proposal)
  const result = await generate(input, f.emit, f)
  assert.deepEqual(result, { proposal: '1. 保留绿色布局\n2. 增加开始和暂停按钮', files: {}, state: null, reply: '' })
  assert.equal(JSON.stringify(input), old)
  assert.equal(f.requests.length, 2)
  for (const { messages, tools } of f.requests) {
    assert.deepEqual(tools.map(t => t.name).sort(), ['propose_plan', 'read_files'])
    assert.match(messages[0].content, /propose_plan/)
    assert.ok(messages.some(m => m.content === '绿色风格'))
    assert.ok(messages.some(m => m.role === 'user' && m.content.includes(spec) && m.images?.[0] === image))
  }
  assert.match(f.requests[1].messages.at(-1)!.content, /Timer/)
  assert.equal(f.events.filter(e => e.type === 'usage').length, 2)
  assert.doesNotMatch(JSON.stringify(f.events), /irrelevant prose|do-not-copy|data:image|save_project/)
})

test('planning blocks even explicitly requested writes and third-party plugins', async () => {
  let invoked = false
  const f = fixture(batch(call('publish', {}), { ...save, id: 'b' }), proposal)
  const result = await generate(input, f.emit, {
    provider: f.provider, tools: [{ name: 'publish', description: 'publish', parameters: {},
      run() { invoked = true; return 'published' } }],
  })
  assert.equal(invoked, false)
  assert.equal(result.state, null)
  assert.ok(result.proposal)
  assert.deepEqual(f.requests[1].messages.filter(m => m.role === 'tool').map(m => m.content),
    ['Tool error: Unknown tool', 'Tool error: Unknown tool'])
})

test('read-only retries never prompt a build and reject blank, copied and oversized proposals', async () => {
  const f = fixture(batch(), proposal)
  assert.ok((await generate(input, f.emit, f)).proposal)
  assert.match(f.requests[1].messages.at(-1)!.content, /propose_plan/)
  assert.doesNotMatch(f.requests[1].messages.at(-1)!.content, /save_project/)
  const invalid = fixture(...[[' ', ''], ['检查文件', spec], ['布局', '长'.repeat(2001)]]
    .map(steps => batch(call('propose_plan', { steps }))))
  await assert.rejects(generate(input, invalid.emit, invalid), e => e instanceof AgentError && e.code === 'validation')
  assert.equal(invalid.requests.length, 3)
})

test('cancellation and provider failures cannot fall through to a build', async () => {
  const controller = new AbortController()
  await assert.rejects(generate({ ...input, signal: controller.signal }, () => {}, {
    provider: { async complete() { controller.abort(); return proposal } },
  }), /aborted/i)
  await assert.rejects(generate(input, () => {}, {
    provider: { async complete() { throw new AgentError('provider', 429) } },
  }), e => e instanceof AgentError && e.status === 429)
})

test('confirmed plan is ephemeral build context, not a second user prompt or archived turn', async () => {
  const plan = '1. 调整布局\n2. 调整文字'
  const f = fixture(batch(save))
  const result = await generate({ ...input, mode: 'build', plan }, f.emit, f)
  assert.ok(f.requests[0].messages.some(m => m.role === 'user' && m.content.includes(input.prompt) && m.content.includes(plan)))
  assert.equal(result.files['index.html'], '<p>Ready</p>')
  assert.equal(result.proposal, undefined)
  assert.equal((result.state as { turns: { request: string }[] }).turns.at(-1)?.request, input.prompt)
  assert.ok(!JSON.stringify(result.state).includes('调整布局'))
})
