import assert from 'node:assert/strict'
import test from 'node:test'
import type { AgentEvent, AgentInput } from '../../shared.js'
import { AgentError, generate } from '../agent/index.js'
import type { Completion, Provider } from '../agent/provider.js'

const input: AgentInput = { prompt: '做一个按行业生成落地页计划的插件', intent: 'author-plugin', files: {},
  model: 'offline', apiKey: 'fixture', baseURL: 'https://fixture.invalid', signal: new AbortController().signal }
const plugin = {
  schema: 1, command: 'industry-plan', version: '1.0.0', mode: 'plan',
  name: '行业落地页', description: '生成行业落地页方案', template: '设计适合 {{industry}} 的落地页',
  fields: [{ key: 'industry', label: '行业', initial: '教育' }],
}
const call = (name: string, value: unknown) => ({
  id: name, type: 'function' as const, function: { name, arguments: JSON.stringify(value) },
})
const proposal = (value: unknown = plugin): Completion => ({
  calls: [call('propose_plugin', value)], text: 'private-model-response', tokens: 80,
})
function fixture(...rows: Completion[]) {
  const events: AgentEvent[] = []
  const requests: Parameters<Provider['complete']>[0][] = []
  const provider: Provider = {
    async complete(request) {
      requests.push(request)
      request.emit({ type: 'usage', input: 300, output: 80 })
      request.emit({ type: 'delta', text: 'private-model-response' })
      request.emit({ type: 'plan', tasks: ['private-model-plan'] })
      return rows.shift()!
    },
  }
  return { provider, events, requests, emit: (e: AgentEvent) => events.push(e) }
}

test('authoring proposes data only; mixed calls never run tools and invalid templates are corrected privately', async () => {
  const mixed = proposal()
  mixed.calls.push(call('publish', { private: 'private-value' }))
  const f = fixture(mixed, proposal({ ...plugin, template: '{{private_missing}}' }), proposal())
  let published = false
  const result = await generate(input, f.emit, { ...f, tools: [{
    name: 'publish', description: 'side effect', parameters: {}, run() { published = true; return '' },
  }] })
  assert.deepEqual(result, { plugin, files: {}, state: null, reply: '' })
  assert.equal(published, false)
  assert.equal(f.requests.length, 3)
  assert.equal(f.events.filter(e => e.type === 'usage').length, 3)
  assert.deepEqual(f.events.filter(e => e.type === 'tool').map(e => e.name), ['propose_plugin'])
  assert.doesNotMatch(JSON.stringify(f.events), /private|industry-plan/)
  for (const { messages, tools, maxTokens } of f.requests) {
    assert.deepEqual(tools.map(t => t.name), ['propose_plugin'])
    assert.equal(tools[0].parameters.additionalProperties, false)
    assert.deepEqual((tools[0].parameters.required as string[]).toSorted(), Object.keys(plugin).sort())
    assert.ok(maxTokens <= 2000)
    assert.ok(messages.some(m => m.role === 'user' && m.content.includes(input.prompt)))
    assert.doesNotMatch(JSON.stringify(messages), /private|save_project|read_files|context_history|Workspace context/)
  }
  assert.notDeepEqual(f.requests[0].messages, f.requests[1].messages)
})

test('authoring stops after bounded retries and never accepts incomplete, malformed or executable proposals', async () => {
  const bad = proposal()
  bad.calls[0].function.arguments = '{"private-marker":'
  const f = fixture({ ...proposal(), truncated: true }, bad, proposal({ ...plugin, code: 'private-marker' }))
  await assert.rejects(generate(input, f.emit, f), e => e instanceof AgentError &&
    e.code === 'validation' && !e.message.includes('private-marker'))
  assert.equal(f.requests.length, 3)
  assert.ok(!f.events.some(e => e.type === 'tool'))
  assert.doesNotMatch(JSON.stringify(f.events), /private-marker/)
})

test('new proposals must start at version 1.0.0 even though imports may contain later releases', async () => {
  const f = fixture(proposal({ ...plugin, version: '2.0.0' }), proposal())
  assert.deepEqual((await generate(input, f.emit, f)).plugin, plugin)
  assert.equal(f.requests.length, 2)
})

test('cancellation and provider errors cannot leave an installed plugin or trigger another paid call', async () => {
  const stop = new AbortController()
  const events: AgentEvent[] = []
  const emit = (event: AgentEvent) => events.push(event)
  let calls = 0
  const provider = { async complete() { calls++; stop.abort(); return proposal() } }
  await assert.rejects(generate({ ...input, signal: stop.signal }, emit, { provider }), /aborted/i)
  await assert.rejects(generate({ ...input, signal: stop.signal }, emit, { provider }), /aborted/i)
  assert.equal(calls, 1)
  for (const error of [new AgentError('provider', 429), Error('private-detail')]) {
    await assert.rejects(generate(input, emit, { provider: { async complete() { throw error } } }),
      e => e instanceof AgentError && (error instanceof AgentError ? e.status === 429 : e.code === 'stream'))
  }
  assert.ok(!events.some(e => e.type === 'tool'))
})

test('direct calls reject project context and regular builds never see plugin-authoring tools or instructions', async () => {
  const f = fixture(proposal())
  for (const extra of [{ files: { 'index.html': '<p>x</p>' } }, { state: {} }, { mode: 'plan' as const },
    { target: 'web' as const }, { attachments: [] }, { plan: 'private' }, { goal: { checks: [] } }]) {
    await assert.rejects(generate({ ...input, ...extra }, f.emit, f), e => e instanceof AgentError && e.code === 'validation')
  }
  assert.equal(f.requests.length, 0)
  const build = fixture({ text: '', calls: [call('save_project', {
    changes: [{ path: 'index.html', content: '<p>OK</p>' }], reply: 'ready',
  })] })
  const result = await generate({ ...input, intent: undefined }, build.emit, build)
  assert.equal(result.plugin, undefined)
  assert.doesNotMatch(JSON.stringify(build.requests), /propose_plugin|author-plugin|industry-plan/)
})
