import assert from 'node:assert/strict'
import test from 'node:test'
import { WorkingHistory } from './history.js'
import type { Emit, ToolCall } from './provider.js'

const noop = () => {}
const first = { id: 1, request: 'green header', reply: 'done' }
const second = { id: 2, request: 'dark mode', reply: 'added' }
const state = { turns: [first, second], keep: [2], note: 'keep keyboard shortcuts' }
const current = (history: WorkingHistory) => history.messages('system', 'latest')
const call = (): ToolCall => ({ id: 'tool', type: 'function', function: { name: 'read_files', arguments: '{}' } })

test('explicit turn references recall only the original request, without modifying selection or tool pairs', () => {
  const turns = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, request: 'rule-' + (i + 1) + '!', reply: 'old-reply-' + i }))
  const events: Parameters<Emit>[0][] = []
  const history = new WorkingHistory({ turns, keep: [2], note: 'prior' }, e => events.push(e))
  history.append('inspect', [call()], ['result'])
  for (const [request, expected] of [['参照第一轮', 1], ['恢复第 3 轮', 3], ['Use Turn 7', 7], ['沿用 #12 的规则', 12],
    ['按第十二轮', 12]] as const) {
    const messages = history.messages('system', request)
    assert.deepEqual(messages.map(m => m.role), ['system', 'user', 'assistant', 'user', 'assistant', 'tool'])
    assert.ok(messages[3].content.includes('rule-' + expected + '!'))
    assert.ok(!messages[3].content.includes('old-reply'))
    assert.equal(messages.at(-1)?.content, 'result')
  }
  const saved = history.checkpoint('new', 'ok')
  assert.deepEqual(saved.keep, [2, 13])
  assert.equal(saved.note, 'prior')
  assert.ok(events.some(e => e.type === 'context' && e.action === 'recall'))
  assert.doesNotMatch(JSON.stringify(events), /rule-|old-reply/)
})

test('implicit references expose the gap and retrieval options without disclosing folded text', () => {
  const history = new WorkingHistory(state, noop)
  const projection = () => history.messages('system', '沿用之前的风格').at(-1)!.content
  assert.match(projection(), /"foldedIds":\[1\]/)
  assert.match(projection(), /context_history/)
  assert.doesNotMatch(projection(), /green header/)
  assert.doesNotMatch(history.messages('plan', 'prompt', 'prompt', false).at(-1)!.content, /context_history|foldedIds/)
  history.manage({ action: 'edit', keep: [1,2] })
  assert.doesNotMatch(projection(), /foldedIds/)
})

test('recall is bounded, deduplicated and never follows references in attachments, history or tool results', () => {
  const turns = Array.from({ length: 6 }, (_, i) => ({ id: i + 1, request: 'old-' + (i + 1) + '! #6', reply: '' }))
  const events: Parameters<Emit>[0][] = []
  const history = new WorkingHistory({ turns, keep: [5], note: '#6' }, e => events.push(e))
  history.append('', [call()], ['tool-only'])
  const prompt = 'Keep #5, 第一轮, #1, turn 2, #3, #4'
  const render = () => history.messages('See #6', prompt + '\nAttachment: #6', prompt)
  const messages = render()
  const user = messages[3].content
  assert.equal(user.match(/old-1!/g)?.length, 1)
  assert.match(user, /old-2!/)
  assert.match(user, /old-3!/)
  assert.doesNotMatch(user, /old-[456]!/)
  assert.match(user, /do not invent/i)
  const count = events.length
  assert.deepEqual(render(), messages)
  assert.equal(events.length, count)
  const ignored = history.messages('See #6', 'Attachment: #6', '色值 #6abc 或 return 6')[3].content
  assert.doesNotMatch(ignored, /old-|do not invent/i)
  const missing = history.messages('system', '#7 and #30')[3].content
  assert.match(missing, /do not invent/i)
  assert.doesNotMatch(missing, /tool-only/)
})

test('bare #1 through #99 are references; CSS hex colors are not, even for an archived ID', () => {
  const turns = [1, 99, 123].map(id => ({ id, request: 'original-' + id + '!', reply: '' }))
  const events: Parameters<Emit>[0][] = []
  const history = new WorkingHistory({ turns, keep: [], note: '' }, e => events.push(e))
  const colors = history.messages('system', '用 #123、#1234、#333333、#12345678、#fff、#12AB34、#000。')
  assert.doesNotMatch(colors.at(-1)!.content, /original-|do not invent/i)
  assert.equal(events.length, 0)
  for (const prompt of ['沿用 #1，#99，turn #123', '沿用第一轮、第99轮、第 123 轮']) {
    const text = history.messages('system', prompt).at(-1)!.content
    for (const turn of turns) assert.ok(text.includes(turn.request))
  }
  assert.match(history.messages('system', 'turn #333333').at(-1)!.content, /do not invent/i)
})

test('count and serialized-size eviction are surfaced and never remove the latest turn or summary', () => {
  for (const [n, size] of [[64, 10], [4, 4000]]) {
    const turns = Array.from({length: n}, (_, i) => ({ id: i + 1, request: 'x'.repeat(size), reply: 'z'.repeat(Math.min(size, 800)) }))
    const events: Parameters<Emit>[0][] = []
    const history = new WorkingHistory({ turns, keep: [1], note: 'carry forward' }, e => events.push(e))
    const saved = history.checkpoint('new'.padEnd(size, 'y'), 'r'.repeat(800))
    assert.ok(events.some(e => e.type === 'context' && e.action === 'prune'))
    assert.deepEqual(saved.keep, [n + 1])
    assert.equal(saved.note, 'carry forward')
    assert.ok(JSON.stringify(saved.turns).length <= 24000)
    assert.match(new WorkingHistory(saved, noop).messages('sys', '#1').at(-1)!.content, /do not invent/i)
  }
})

test('an escaped request cannot consume its own checkpoint; the reply is shortened before the request', () => {
  for (const length of [3900, 4000]) {
    const events: Parameters<Emit>[0][] = []
    const history = new WorkingHistory(state, e => events.push(e))
    const question = 'X' + '\u0001'.repeat(length - 1)
    const saved = history.checkpoint(question, 'a'.repeat(800))
    assert.equal(saved.turns.length, 1)
    assert.equal(saved.note, state.note)
    assert.deepEqual(saved.keep, [saved.turns[0].id])
    assert.ok(JSON.stringify(saved.turns).length <= 24000)
    const latest = current(new WorkingHistory(saved, noop))[1].content
    assert.ok(latest.startsWith('X'))
    if (length === 3900) assert.equal(latest, question)
    else assert.ok(latest.endsWith('…'))
    assert.ok(events.some(e => e.type === 'context' && e.action === 'truncate'))
    assert.doesNotMatch(JSON.stringify(events), /X/)
  }
})

test('a valid final ID at the client ceiling cannot invalidate the next checkpoint', () => {
  const raw = { ...state, turns: [{ ...first, id: 1e9 - 1 }, { ...second, id: 1e9 }], keep: [1e9] }
  const events: Parameters<Emit>[0][] = []
  const history = new WorkingHistory(raw, e => events.push(e))
  const saved = history.checkpoint('latest request', 'latest reply')
  assert.ok(events.some(e => e.type === 'context' && e.action === 'reindex'))
  assert.deepEqual(saved.keep, [2, 3])
  const restored = current(new WorkingHistory(saved, noop))
  assert.deepEqual(restored.slice(1, -1).map(m => m.content),
    [second.request, second.reply, 'latest request', 'latest reply'])
  assert.deepEqual(raw.keep, [1e9])
})

test('checkpoint keeps the latest 64 turns with stable IDs and prunes references', () => {
  let history = new WorkingHistory(undefined, noop)
  for (let i = 1; i < 80; i++) history = new WorkingHistory(history.checkpoint('q' + i, 'ok'), noop)
  const saved = history.checkpoint('q80', 'ok')
  assert.equal(saved.turns.length, 64)
  assert.deepEqual(saved.keep, Array.from({ length: 64 }, (_, i) => 17 + i))
  assert.equal(saved.turns[0].request, 'q17')
  assert.equal(saved.turns.at(-1)?.request, 'q80')
  assert.throws(() => history.manage({ action: 'read', id: 1 }), /Unknown block/)
  assert.throws(() => history.select([1], 'stale'), /increasing original IDs/)
})

test('JSON character limit evicts oldest turns before count limit and clips only replies', () => {
  let history = new WorkingHistory(undefined, noop)
  const prompt = '"'.repeat(4000)
  for (let i = 0; i < 10; i++) history = new WorkingHistory(history.checkpoint(prompt, 'r'.repeat(801)), noop)
  const saved = history.checkpoint(prompt, 'r'.repeat(801))
  assert.ok(JSON.stringify(saved.turns).length <= 24000)
  assert.deepEqual(saved.keep, [10, 11])
  assert.equal(saved.turns[1].request, prompt)
  assert.equal(saved.turns[1].reply.length, 800)
})

test('invalid or out-of-budget client state is discarded in full', () => {
  const expected = current(new WorkingHistory(undefined, noop))
  for (const raw of [
    's', null, { ...state, turns: Array(65).fill(first) },
    { ...state, turns: [second, first] }, { ...state, turns: [first, first] },
    { ...state, turns: [{ ...first, id: -1 }, second] },
    { ...state, turns: [{ ...first, request: 'x'.repeat(4001) }, second] },
    { ...state, turns: [{ ...first, reply: 'x'.repeat(801) }, second] },
    { ...state, turns: Array.from({ length: 10 }, (_, i) => ({ id: i + 1, request: 'x'.repeat(4000), reply: '' })) },
    { ...state, keep: [2, 1] }, { ...state, keep: [0] }, { ...state, note: 'x'.repeat(1201) },
  ]) assert.deepEqual(current(new WorkingHistory(raw, noop)), expected)
})

test('in-memory accepted archive is isolated from mutable source, copies and plugin messages', () => {
  const raw = structuredClone(state)
  const history = new WorkingHistory(raw, noop)
  raw.turns[1].request = 'changed'
  const snapshot = history.checkpoint('q', 'a')
  snapshot.turns[1].request = 'mutated checkpoint'
  assert.equal(current(history)[1].content, second.request)
  const calls = [call()]
  history.append('', calls, ['original'])
  calls[0].function.arguments = 'mutated input'
  const messages = current(history)
  const assistant = messages.at(-2)!
  assert.ok(assistant.role === 'assistant' && assistant.tool_calls)
  assert.equal(assistant.tool_calls[0].function.arguments, '{}')
  assistant.tool_calls[0].function.arguments = 'mutated output'
  messages.at(-1)!.content = 'new output'
  const block = JSON.parse(history.manage({ action: 'read', id: 3 }))
  assert.equal(block[0].tool_calls[0].function.arguments, '{}')
  assert.equal(block[1].content, 'original')
})

test('archive search sees folded evidence without reactivating it; read/list use original IDs', () => {
  const history = new WorkingHistory(state, noop)
  history.append('', [call()], ['long'.repeat(8000)])
  const before = current(history)
  const hits = JSON.parse(history.manage({ action: 'search', query: 'GREEN' }))
  assert.equal(hits.length, 1)
  assert.equal(hits[0].id, 1)
  assert.equal(hits[0].active, false)
  assert.equal(JSON.parse(history.manage({ action: 'list' })).length, 3)
  assert.equal(history.manage({ action: 'read', id: 3 }).length, 8000)
  assert.throws(() => history.manage({ action: 'erase' }), /Unknown context/)
  assert.deepEqual(current(history), before)
})

test('multiple pending edits rollback together without dropping fresh tool batches', () => {
  const history = new WorkingHistory(state, noop)
  history.select([1], 'new')
  history.accept()
  history.select([], 'pending')
  history.append('step one', [call()], ['one'])
  history.select([2], 'another')
  history.append('step two', [call()], ['two'])
  assert.equal(history.rollback(), true)
  assert.equal(history.rollback(), false)
  const restored = current(history)
  assert.ok(restored.some(m => m.content === first.request))
  assert.ok(!restored.some(m => m.content === second.request))
  assert.deepEqual(restored.filter(m => m.role === 'tool').map(m => m.content), ['one', 'two'])
  assert.throws(() => history.select([3], 'new', 'memory'), /original IDs/)
  assert.throws(() => history.select([], 'x'.repeat(1201)), /note/)
  assert.deepEqual(history.checkpoint('latest', 'ok'), {
    turns: [...state.turns, { id: 3, request: 'latest', reply: 'ok' }], keep: [1, 3], note: 'new',
  })
})

test('compact folds whole older tool batches, preserving source evidence, the active turns and the latest parallel batch', () => {
  const events: Parameters<Emit>[0][] = []
  const history = new WorkingHistory(state, e => events.push(e))
  const tool = (id: string, name = 'read_files', args = '{}'): ToolCall =>
    ({ id, type: 'function', function: { name, arguments: args } })
  history.append('read', [tool('read')], ['secret-source-' + 'x'.repeat(30000)])
  history.append('repair', [tool('save', 'save_project', JSON.stringify({ content: 'failed-draft-' + 'z'.repeat(24000) }))],
    ['Tool error: invalid'])
  history.append('inspect', [tool('a'), tool('b')], ['first result', 'second result'])
  const before = current(history)
  const checkpoint = history.checkpoint('latest', 'saved')
  assert.equal(history.compact(2000), true)
  const after = current(history)
  assert.ok(JSON.stringify(after).length < JSON.stringify(before).length * 0.05)
  assert.deepEqual(after.slice(0, 3), before.slice(0, 3))
  assert.deepEqual(after.slice(4), before.slice(-3))
  assert.match(after[3].content, /"activeIds":\[2,5\]/)
  assert.match(after[3].content, /"foldedToolIds":\[3,4\]/)
  assert.match(after[3].content, /keep keyboard shortcuts/)
  assert.match(after[3].content, /Current request: latest/)
  assert.doesNotMatch(JSON.stringify(after), /secret-source|failed-draft/)
  assert.deepEqual(history.checkpoint('latest', 'saved'), checkpoint)
  assert.equal(history.compact(0), false)
  assert.deepEqual(events.map(e => e.type === 'context' && e.action), ['compact'])
  assert.doesNotMatch(JSON.stringify(events), /secret-source|failed-draft|first result|keyboard/)
  assert.match(history.manage({ action: 'read', id: 3 }), /secret-source/)
  assert.equal(JSON.parse(history.manage({ action: 'search', query: 'failed-draft' }))[0].active, false)
  assert.deepEqual(current(history), after)
  history.manage({ action: 'edit', keep: [2, 3, 4, 5] })
  assert.deepEqual(current(history), before)
})

test('compact compares serialized temporary evidence only and removes no more than needed', () => {
  const history = new WorkingHistory(state, noop)
  assert.equal(history.compact(0), false)
  for (const value of ['one', 'two', 'three']) history.append('', [call()], [value.repeat(100) + '\n'.repeat(200)])
  const batchMessages = current(history).slice(4)
  const size = JSON.stringify(batchMessages).length
  assert.equal(history.compact(size), false)
  assert.equal(history.compact(size - 1), true)
  assert.deepEqual(current(history).slice(4), batchMessages.slice(2))
  assert.equal(history.compact(size - 1), false)
  assert.equal(history.rollback(), false)
  assert.doesNotMatch(history.messages('sys', 'req', 'req', false)[3].content, /context_history|foldedToolIds/)
})

test('continuation size measures every serialized temporary batch, including inactive ones, but not saved turns', () => {
  const history = new WorkingHistory(state, noop)
  assert.equal(history.archiveCharacters(), 0)
  history.append('first', [call()], ['\n"'.repeat(100)])
  history.append('second', [call()], ['result'])
  const messages = current(history)
  const size = JSON.stringify(messages.slice(4, 6)).length + JSON.stringify(messages.slice(6)).length
  assert.equal(history.archiveCharacters(), size)
  assert.equal(history.compact(10), true)
  history.select([], 'short')
  const child = history.fork(noop)
  assert.equal(child.archiveCharacters(), size)
  child.append('next', [call()], ['extra'])
  assert.ok(child.archiveCharacters() > size)
  assert.equal(history.archiveCharacters(), size)
  assert.equal(new WorkingHistory(child.checkpoint('new', 'saved'), noop).archiveCharacters(), 0)
})

test('manual edit and reset remain atomic during compaction, including rollback with newer evidence', () => {
  const history = new WorkingHistory(state, noop)
  history.append('first', [call()], ['old'])
  history.append('second', [call()], ['recent'])
  history.compact(0)
  const folded = current(history)
  for (const action of ['edit', 'reset_edit']) {
    history.manage({ action, keep: [1, 3, 4] })
    assert.equal(history.compact(0), false)
    assert.deepEqual(current(history).slice(-4).map(m => m.content), ['first', 'old', 'second', 'recent'])
    assert.equal(history.rollback(), true)
    assert.deepEqual(current(history), folded)
  }
  history.manage({ action: 'edit', keep: [3] })
  history.accept()
  assert.equal(history.compact(0), false)
  assert.equal(current(history).at(-1)?.content, 'old')
  history.append('new', [call()], ['fresh'])
  assert.equal(history.compact(0), true)
  assert.deepEqual(current(history).slice(-2).map(m => m.content), ['new', 'fresh'])
})

test('fork rebinds events and isolates active and pending views while retaining folded evidence and recall state', () => {
  const parentEvents: Parameters<Emit>[0][] = []
  const childEvents: Parameters<Emit>[0][] = []
  const history = new WorkingHistory(state, e => parentEvents.push(e))
  history.append('before', [call()], ['original'])
  history.select([], 'pending')
  history.append('editing', [call()], ['selected'])
  const before = history.messages('system', '第一轮')
  const fork = history.fork(e => childEvents.push(e))
  assert.deepEqual(fork.messages('system', '第一轮'), before)
  assert.equal(childEvents.length, 0)
  fork.append('after', [call()], ['independent'])
  assert.equal(fork.rollback(), true)
  assert.deepEqual(current(fork).filter(m => m.role === 'tool').map(m => m.content), ['original', 'selected', 'independent'])
  assert.equal(fork.checkpoint('latest', 'saved').note, state.note)
  assert.equal(fork.compact(0), true)
  assert.match(fork.manage({ action: 'read', id: 3 }), /original/)
  assert.doesNotMatch(JSON.stringify(fork.checkpoint('latest', 'saved')), /independent|original|selected/)
  assert.deepEqual(history.messages('system', '第一轮'), before)
  assert.deepEqual(parentEvents.map(e => e.type === 'context' && e.action), ['edit', 'recall'])
  assert.throws(() => history.manage({ action: 'read', id: 5 }), /Unknown block/)
  assert.equal(history.rollback(), true)
  assert.deepEqual(current(history).filter(m => m.role === 'tool').map(m => m.content), ['original', 'selected'])
  assert.deepEqual(childEvents.map(e => e.type === 'context' && e.action), ['rollback', 'compact', 'read'])
})
