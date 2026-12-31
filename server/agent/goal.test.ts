import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AgentEvent, AgentInput, GoalCheck, GoalFinding } from '../../shared.js'
import { generate } from './index.js'
import { AgentError } from './errors.js'
import { BudgetPaused } from './checkpoint.js'
import { WorkingHistory } from './history.js'
import { previewPatch } from './tools.js'
import type { Completion, Provider } from './provider.js'

const checks: GoalCheck[] = [
  { title: '初始状态', steps: [{ action: 'visible', target: '开始' }] },
  { title: '点击开始', steps: [{ action: 'click', target: '开始' }, { action: 'visible', target: '暂停' }] },
  { title: '整体风格是否舒适', steps: [] },
]
const findings: GoalFinding[] = [
  { status: 'pass', detail: '找到开始' }, { status: 'fail', detail: '没有找到暂停' },
  { status: 'manual', detail: '用户判断' },
]
const input: AgentInput = { apiKey: '', baseURL: 'https://fixture.invalid', model: 'test', mode: 'goal',
  signal: new AbortController().signal, prompt: '做一个计时器', files: {} }
const files = { 'index.html': '<button onclick="this.textContent=1">开始</button>' }
const call = (name: string, args: object) => ({ id: name, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } })
const batch = (...calls: Completion['calls']): Completion => ({ calls, text: '', tokens: 80 })
const propose = batch(call('propose_goal', { checks, suggestion: '' }))
const save = (path: string, content: string, find?: string) => batch(call('save_project', {
  changes: [{ path, content, find }], reply: '已全部通过', plan: ['验证已通过'], keep: [], note: 'Timer',
}))
function fixture(...steps: Completion[]) {
  const requests: Parameters<Provider['complete']>[0][] = []
  const events: AgentEvent[] = []
  const provider: Provider = {
    async complete(request) {
      requests.push(request)
      request.emit({ type: 'usage', input: 100, output: 80 })
      request.emit({ type: 'delta', text: '已全部通过' })
      assert.ok(steps.length)
      return steps.shift()!
    },
  }
  return { provider, requests, events, emit: (e: AgentEvent) => events.push(e) }
}

test('invalid preview edits never replace the draft or consume a browser probe', async () => {
  const emit = () => {}
  const workspace = { files, history: new WorkingHistory(null, emit), emit, signal: input.signal }
  let probes = 0
  const tool = previewPatch('app', [1], async () => {
    probes++
    return { outcome: 'pass', completed: 2 }
  })
  await assert.rejects(async () => tool.run({ index: 1, changes: [{ path: 'app.js', content: 'const =' }] }, workspace))
  assert.equal(workspace.files, files)
  assert.equal(probes, 0)
  await tool.run({ index: 1, changes: [{ path: 'app.js', content: 'const count = 0' }] }, workspace)
  assert.equal(probes, 1)
})

test('repair probes only failed checks once, then saves the tested draft without rewriting it', async () => {
  const changes = [{ path: 'index.html', find: '=1', content: "='暂停'" }]
  const probeCall = (index: number) => batch(call('preview_patch', { index, changes }))
  const f = fixture(probeCall(0), probeCall(2), probeCall(1), probeCall(1),
    batch(call('save_project', { changes: [], keep: [], note: 'Timer', plan: [], reply: 'ready' })))
  const seen: number[] = []
  const result = await generate({ ...input, files, goal: { checks, findings }, async probe(draft, index) {
    seen.push(index)
    assert.match(draft['index.html'], /暂停/)
    return { outcome: 'pass', completed: 2 }
  } }, f.emit, f)
  assert.deepEqual(seen, [1])
  assert.match(result.files['index.html'], /暂停/)
  assert.doesNotMatch(files['index.html'], /暂停/)
  assert.ok(f.requests[0].tools.some(t => t.name === 'preview_patch'))
  assert.ok(!f.requests[3].tools.some(t => t.name === 'preview_patch'))
  assert.ok(f.requests[3].messages.some(m => m.role === 'tool' && m.content.includes('"completed":2')))
})

test('a timed-out probe survives a budget checkpoint without granting a second probe', async () => {
  const changes = [{ path: 'index.html', find: '=1', content: "='暂停'" }]
  const preview = call('preview_patch', { index: 1, changes })
  const f = fixture(batch({ ...preview, id: 'first' }, { ...preview, id: 'second' }), { ...batch(preview), tokens: 13000 },
    { ...batch(call('read_files', { paths: ['index.html'] })), tokens: 11920 })
  let probes = 0
  const request = { ...input, files, goal: { checks, findings }, async probe() {
    probes++
    return { outcome: 'unavailable' as const, completed: 0 }
  } }
  const error = await generate(request, f.emit, f).catch(e => e)
  assert.ok(error instanceof BudgetPaused, String(error))
  const resume = fixture(batch(call('save_project', { changes: [], keep: [], note: 'Timer', plan: [], reply: 'ready' })))
  const result = await generate({ ...request, resumePoint: error.point }, resume.emit, resume)
  assert.equal(probes, 1)
  assert.ok(!resume.requests[0].tools.some(t => t.name === 'preview_patch'))
  assert.match(result.files['index.html'], /暂停/)
})

test('goal discovery inspects prior context and attachments without enabling writes, plugins or a checkpoint', async () => {
  const f = fixture(batch(call('read_files', { paths: ['index.html'] }), call('publish', {}),
    call('save_project', { changes: [{ path: 'index.html', content: '<p>invalid</p>' }] })), propose)
  let invoked = false
  const original = { ...files }
  const result = await generate({ ...input, files,
    state: { turns: [{ id: 1, request: '绿色风格', reply: 'OK' }], keep: [1], note: '' },
    attachments: [{ kind: 'text', name: 'requirements.txt', text: 'reference-only' }],
  }, f.emit, { ...f, tools: [{ name: 'publish', description: 'publish', parameters: {}, run() { invoked = true; return '' } }] })
  assert.deepEqual(result, { checks, files: {}, reply: '', state: null })
  assert.deepEqual(files, original)
  assert.equal(invoked, false)
  assert.equal(f.events.filter(e => e.type === 'usage').length, 2)
  assert.doesNotMatch(JSON.stringify(f.events), /已全部通过|reference-only/)
  assert.deepEqual(f.requests[0].tools.map(t => t.name).sort(), ['propose_goal', 'read_files'])
  const messages = f.requests[1].messages
  assert.ok(messages.some(m => m.content === '绿色风格'))
  assert.ok(messages.some(m => m.content.includes('reference-only')))
  assert.ok(messages.some(m => m.role === 'tool' && m.content.includes('开始')))
  assert.equal(messages.filter(m => m.content === 'Tool error: Unknown tool').length, 2)
})

test('one read-only goal call keeps checks and only surfaces a suggested goal when clarification is needed', async () => {
  const suggestion = '点击「今日打卡」后，页面显示「今日已打卡」。'
  for (const [prompt, button, target, text] of [
    ['计数器从 0 开始，点击加一后刷新仍显示 1', '加一', '1', ''],
    ['做个打卡应用', '今日打卡', '今日已打卡', suggestion],
  ]) {
    const steps = [{ action: 'click', target: button }, { action: 'visible', target }]
    if (!text) steps.splice(1, 0, { action: 'reload', target: '' })
    const tasks = [{ title: target, steps }]
    const f = fixture(batch(call('propose_goal', { checks: tasks, suggestion: text ? '  ' + text + '\n' : '' })))
    assert.deepEqual(await generate({ ...input, prompt }, f.emit, f), {
      checks: tasks, files: {}, state: null, reply: '', ...(text && { goalSuggestion: text }),
    })
    assert.equal(f.requests.length, 1)
    const schema = f.requests[0].tools.find(t => t.name === 'propose_goal')!.parameters
    assert.deepEqual(schema.required, ['suggestion', 'checks'])
    const { suggestion: field } = schema.properties as Record<string, Record<string, unknown>>
    assert.equal(field.type, 'string')
    assert.equal(field.maxLength, 600)
    assert.ok(!JSON.stringify(f.events).includes(suggestion))
  }
})

test('goal suggestions are required, bounded after trimming, and never leak a rejected value', async () => {
  const accepted = '请'.repeat(600)
  for (const invalid of [{}, { suggestion: null }, { suggestion: 1 }, { suggestion: accepted + '多' },
    { suggestion: '', extra: true }]) {
    const f = fixture(batch(call('propose_goal', { checks, ...invalid })),
      batch(call('propose_goal', { checks, suggestion: ' ' + accepted + ' ' })))
    const result = await generate(input, f.emit, f)
    assert.equal(result.goalSuggestion, accepted)
    assert.match(f.requests[1].messages.at(-1)!.content, /suggestion/)
    assert.ok(!JSON.stringify(f.events).includes(accepted))
  }
})

test('goal discovery corrects missing tools and malformed checks, with bounded retries', async () => {
  const invalid = batch(call('propose_goal', { suggestion: '', checks: [{ title: '只看风格', steps: [] }] }))
  const f = fixture(batch(), invalid, propose)
  assert.deepEqual((await generate(input, f.emit, f)).checks, checks)
  assert.match(f.requests[1].messages.at(-1)!.content, /propose_goal/)
  assert.match(f.requests[2].messages.at(-1)!.content, /Tool error/)
  const exhausted = fixture(invalid, invalid, invalid)
  await assert.rejects(generate(input, exhausted.emit, exhausted), e => e instanceof AgentError && e.code === 'validation')
  assert.equal(exhausted.requests.length, 3)
})

test('goal discovery rejects copied documents and retries with the same temporary references', async () => {
  const text = 'These notes belong to the current request only.'
  const dataURL = 'data:image/png;base64,abcd'
  const f = fixture(batch(call('propose_goal', {
    checks: [{ ...checks[0], title: text }], suggestion: '',
  })), propose)
  const result = await generate({ ...input, attachments: [
    { kind: 'text', name: 'notes.txt', text }, { kind: 'image', name: 'sample.png', dataURL },
  ] }, f.emit, f)
  assert.deepEqual(result.checks, checks)
  assert.equal(f.requests.length, 2)
  for (const { messages } of f.requests) {
    assert.ok(messages.some(m => m.role === 'user' && m.content.includes(text) && m.images?.[0] === dataURL))
  }
  assert.doesNotMatch(JSON.stringify([result, f.events]), /These notes|data:image/)
})

test('goal suggestion retries copied attachment content, file names and image data without publishing them', async () => {
  const text = 'private "quoted" notes\nonly for this request'
  const name = 'private-notes.txt'
  const dataURL = 'data:image/png;base64,abcd'
  for (const copied of [text, text.slice(4, 33).replace('\n', ' '), name, dataURL]) {
    const f = fixture(batch(call('propose_goal', { checks, suggestion: '点击查看 ' + copied })), propose)
    const result = await generate({ ...input, attachments: [
      { kind: 'text', name, text }, { kind: 'image', name: 'sample.png', dataURL },
    ] }, f.emit, f)
    assert.deepEqual(result, { checks, files: {}, reply: '', state: null })
    assert.equal(f.requests.length, 2)
    assert.doesNotMatch(JSON.stringify(f.events), /private|data:image/)
  }
})

test('every target builds against fixed checks; the model cannot report a successful acceptance test', async () => {
  for (const [target, path, source] of [
    ['app', 'index.html', files['index.html']], ['web', 'index.html', files['index.html']],
    ['react', 'src/App.tsx', "import React from 'react'; export default function App(){return <p>开始</p>}"],
    ['expo', 'app/index.tsx', "import React from 'react'; import {Text} from 'react-native'; export default function Screen(){return <Text>开始</Text>}"],
  ] as const) {
    const f = fixture(save(path, source))
    const result = await generate({ ...input, target, goal: { checks } }, f.emit, f)
    assert.deepEqual(result.files, { [path]: source })
    assert.equal(result.checks, undefined)
    assert.doesNotMatch(JSON.stringify([result.reply, result.state, f.events]), /已全部通过|验证已通过/)
    const req = f.requests[0]
    assert.ok(req.messages.some(m => m.role === 'user' && m.content.includes(input.prompt) && m.content.includes(JSON.stringify(checks))))
    assert.ok(!req.tools.some(t => t.name === 'propose_goal'))
    assert.ok(JSON.stringify(req.tools).includes(path))
  }
})

test('repair receives fixed checks and evidence alongside the candidate; prior passing cases are protected', async () => {
  const f = fixture(batch(call('read_files', { paths: ['index.html'] })), save('index.html', "='暂停'", '=1'))
  const goal = structuredClone({ checks, findings })
  const result = await generate({ ...input, files, goal }, f.emit, f)
  assert.match(result.files['index.html'], /暂停/)
  assert.deepEqual(goal, { checks, findings })
  const messages = f.requests[1].messages
  assert.match(messages[0].content, /已通过|passing/i)
  assert.ok(messages.some(m => m.role === 'user' && m.content.includes(JSON.stringify(findings)) && m.content.includes(JSON.stringify(checks))))
  assert.doesNotMatch(JSON.stringify(result.state), /没有找到暂停/)
})

test('aborting any goal stage prevents tool execution', async () => {
  for (const goal of [undefined, { checks }, { checks, findings }]) {
    const controller = new AbortController()
    const events: AgentEvent[] = []
    await assert.rejects(generate({ ...input, files, goal, signal: controller.signal }, e => events.push(e), {
      provider: { async complete() { controller.abort(); return propose } },
    }), /aborted/i)
    assert.ok(!events.some(e => e.type === 'tool'))
  }
})

test('non-HTTP callers cannot mix a confirmed plan with goal checks or repair an empty project', async () => {
  const f = fixture()
  for (const stage of [{ plan: '混合计划' }, { goal: { checks, findings } }]) {
    await assert.rejects(generate({ ...input, ...stage }, f.emit, f),
      e => e instanceof AgentError && e.code === 'validation')
  }
  assert.equal(f.requests.length, 0)
})
