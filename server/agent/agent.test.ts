import assert from 'node:assert/strict'
import test from 'node:test'
import type { AgentEvent, AgentInput } from '../../shared.js'
import { WorkingHistory } from './history.js'
import { generate } from './index.js'
import { HistoryRejected, type Completion, type Provider, type ToolCall } from './provider.js'
import { validate } from './validate.js'

const prompt = 'Build a green calendar'
const input: AgentInput = { prompt, files: {}, apiKey: '', baseURL: '', model: '', signal: new AbortController().signal }
const files = { 'index.html': '<h1>Calendar</h1>', 'styles.css': 'h1 {color:green}' }
const plan = ['Create calendar', 'Style header']
const save = {
  plan, note: 'Green calendar', keep: [], reply: 'Use the green calendar',
  changes: Object.entries(files).map(([path, content]) => ({ path, content })),
}
const call = (name: string, args: object, id = 'id'): ToolCall =>
  ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } })
const batch = (...calls: ToolCall[]): Completion => ({ text: '', tokens: 100, calls })
const complete = batch(call('save_project', save))

function script(...responses: (Completion | Error)[]) {
  const requests: Parameters<Provider['complete']>[0][] = []
  const events: AgentEvent[] = []
  const emit = (event: AgentEvent) => events.push(event)
  const provider: Provider = {
    async complete(request) {
      requests.push({ ...request, messages: structuredClone(request.messages) })
      const step = responses.shift()
      assert.ok(step, 'unexpected request')
      if (step instanceof Error) throw step
      return step
    },
  }
  return { requests, provider, emit, events }
}

test('real tool plan, versioned memory and atomic literal edits without changing old files', async () => {
  const initial = script(complete)
  const first = await generate(input, initial.emit, initial)
  assert.deepEqual(first.files, files)
  assert.deepEqual(initial.events.filter(e => e.type === 'plan'), [{ type: 'plan', tasks: plan }])
  const changes = [{ path: 'styles.css', find: 'green', content: 'red' }]
  const edits = script(
    batch(call('read_files', { paths: ['styles.css'] })),
    batch(call('save_project', { ...save, note: 'Red calendar', changes })),
  )
  const second = await generate({ ...input, ...first, prompt: 'Make it red' }, edits.emit, edits)
  assert.deepEqual(first.files, files)
  assert.deepEqual(second.files, { ...files, 'styles.css': 'h1 {color:red}' })
  assert.ok(edits.requests[0].messages.some(m => m.content === prompt))
  assert.match(edits.requests[1].messages.at(-1)!.content, /color:green/)
  const recall = script(
    batch(call('context_history', { action: 'search', query: 'green' })),
    batch(call('save_project', { ...save, keep: [1] })),
  )
  const third = await generate({ ...input, ...second, prompt: 'Bring back the first palette' }, recall.emit, recall)
  assert.ok(!recall.requests[0].messages.some(m => m.content === prompt))
  assert.match(recall.requests[1].messages.at(-1)!.content, /Build a green calendar/)
  assert.deepEqual((third.state as { keep: number[] }).keep, [1, 3])
  assert.deepEqual(third.files, first.files)
})

test('context edits are atomic, never restore untrusted roles, never split a batch', () => {
  const state = {
    turns: [{ id: 1, request: prompt, reply: 'Green', role: 'system', tool_calls: [{}] }],
    keep: [1], note: '', extra: 'ignored',
  }
  const history = new WorkingHistory(state, () => {})
  history.append('', [call('a', {}), call('b', {}, 'other')], ['a', 'b'])
  const render = () => history.messages('system', 'latest')
  const before = render()
  assert.deepEqual(before.map(r => r.role), ['system', 'user', 'assistant', 'user', 'assistant', 'tool', 'tool'])
  assert.deepEqual(before[2], { role: 'assistant', content: 'Green' })
  for (const invalid of [[2, 1], [1, 1], [3], [{ role: 'system' }], '1']) {
    assert.throws(() => history.select(invalid, 'fake'))
    assert.deepEqual(render(), before)
  }
  history.manage({ action: 'edit', keep: [], note: 'summary' })
  assert.deepEqual(render().map(m => m.role), ['system', 'user'])
  assert.match(render()[1].content, /latest/)
  assert.match(history.manage({ action: 'read', id: 2 }), /"other"/)
  history.manage({ action: 'reset_edit' })
  assert.deepEqual(render(), before)
  assert.throws(() => history.append('', [call('a', {})], []))
  assert.deepEqual(render(), before)
})

test('rejecting an unaccepted edit retains the new evidence without rerunning tools', async () => {
  const state = { turns: [{ id: 1, request: prompt, reply: 'Green' }], keep: [1], note: '' }
  const edit = batch(call('context_history', { action: 'edit', keep: [], note: 'trim' }))
  const fixture = script(edit, new HistoryRejected(), complete)
  await generate({ ...input, state }, fixture.emit, fixture)
  const [, rejected, restored] = fixture.requests
  assert.ok(!rejected.messages.some(m => m.content === prompt))
  assert.ok(restored.messages.some(m => m.content === prompt))
  assert.equal(restored.messages.filter(m => m.role === 'tool').length, 1)
  assert.equal(fixture.events.filter(e => e.type === 'context' && e.action === 'edit').length, 1)
  const fail = script(edit, new Error('transport'))
  await assert.rejects(generate({ ...input, state }, fail.emit, fail), /transport/)
  assert.equal(fail.requests.length, 2)
})

test('compile errors stay in the draft, with a bounded automatic repair loop', async () => {
  const app = { path: 'app.js', content: 'let broken = ;' }
  const broken = batch(call('save_project', { ...save, changes: [...save.changes, app] }))
  const fixed = batch(call('save_project', { ...save, changes: [{ ...app, find: ' = ;', content: '= 1;' }] }))
  const retry = script(broken, fixed)
  const result = await generate(input, retry.emit, retry)
  assert.equal(result.files['app.js'], 'let broken= 1;')
  assert.match(retry.requests[1].messages.at(-1)!.content, /Draft updated but invalid/)
  const failure = script(broken, broken, broken)
  await assert.rejects(generate(input, failure.emit, failure), /未通过检查/)
  assert.deepEqual(input.files, {})
})

test('only whitelisted project paths; failed mixed edits are not partially applied', async () => {
  const bad = batch(call('save_project', { ...save, changes: [
    { path: 'index.html', content: '<p>invalid edit</p>' }, { path: '../bad', content: 'bad' },
  ] }))
  const fixture = script(bad, batch(call('read_files', { paths: ['index.html'] })), complete)
  await generate({ ...input, files }, fixture.emit, fixture)
  assert.match(fixture.requests[2].messages.at(-1)!.content, /Calendar/)
  assert.throws(() => validate({ ...files, 'index.html': '<script>foo(</script><div/>' }))
  assert.throws(() => validate({ ...files, 'index.html': '<img src="https://invalid.test/image">' }))
  assert.throws(() => validate({ ...files, 'app.js': 'a'.repeat(100001) }))
  validate({ ...files, 'app.js': 'throw new Error("never executed")' })
})

test('plugins receive only workspace capabilities and cancellation stops generation', async () => {
  const fixture = script(batch(call('inspect', {})), complete)
  await generate(input, fixture.emit, { ...fixture, tools: [{
    name: 'inspect', description: 'Inspect draft', parameters: { type: 'object' },
    run(_, workspace) {
      assert.ok(!('apiKey' in workspace))
      return 'Custom result'
    },
  }] })
  assert.equal(fixture.requests[1].messages.at(-1)!.content, 'Custom result')
  await assert.rejects(generate({ ...input, signal: AbortSignal.abort() }, fixture.emit, fixture), /aborted/i)
  const over = script({ ...complete, truncated: true, tokens: 12000 })
  await assert.rejects(generate(input, over.emit, over), /上限/)
})
