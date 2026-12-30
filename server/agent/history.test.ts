import assert from 'node:assert/strict'
import test from 'node:test'
import { WorkingHistory } from './history.js'
import type { ToolCall } from './provider.js'

const noop = () => {}
const first = { id: 1, request: 'green header', reply: 'done' }
const second = { id: 2, request: 'dark mode', reply: 'added' }
const state = { turns: [first, second], keep: [2], note: 'keep keyboard shortcuts' }
const current = (history: WorkingHistory) => history.messages('system', 'latest')
const call = (): ToolCall => ({ id: 'tool', type: 'function', function: { name: 'read_files', arguments: '{}' } })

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
  assert.throws(() => history.select([3], 'new', true), /original IDs/)
  assert.throws(() => history.select([], 'x'.repeat(1201)), /note/)
  assert.deepEqual(history.checkpoint('latest', 'ok'), {
    turns: [...state.turns, { id: 3, request: 'latest', reply: 'ok' }], keep: [1, 3], note: 'new',
  })
})
