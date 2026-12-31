import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { productCases } from './product.mjs'
import { longCases } from './long.mjs'
import { diagnose, observeContext } from './diagnose.mjs'

test('model actions, automatic context events and effective prior selections are distinct, with no free text', async () => {
  const turns = []
  const state = { turns: [{ id: 1 }, { id: 2 }, { id: 3 }], keep: [1, 3], note: 'secret', rules: [{key:'private',value:'secret'}] }
  const result = await observeContext(turns, async record => {
    record({ type: 'context', action: 'search', detail: 'secret' })
    record({ type: 'context', action: 'recall', detail: 'secret' })
    record({ type: 'context', action: 'secret' })
    record({ type: 'tool', name: 'secret' })
    return { state }
  })
  assert.equal(result.state, state)
  assert.deepEqual(turns, [{ actions: ['search', 'recall'], keptPrior: [1], archived: 3, noteChars: 6, ruleCount: 1 }])
})

let browser
test('budget failures still report per-turn usage and bounded source read offsets, never tool payloads', async () => {
  const turns = []
  await assert.rejects(observeContext(turns, async record => {
    record({type:'usage', input:45, output:20, cached:30})
    record({type:'usage', input:60, output:10})
    record({type:'context', action:'compact', detail:'private'})
    record({type:'tool', name:'read_files', detail:'private', ranges:[
      {path:'app.js',offset:10,length:42,source:'private'}, {path:'private',offset:0,length:1},
    ]})
    throw new Error('budget')
  }), /budget/)
  assert.deepEqual(turns, [{actions:['compact'], usage:{calls:2,input:105,output:30,cached:30},
    reads:[{path:'app.js',offset:10,length:42}]}])
})
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH }) })
after(async () => { await browser?.close() })

test('a successful verification keeps capture, viewport and reload, leaving no diagnostic', async () => {
  const trace = {}
  let captured = false
  const result = await diagnose(browser, { 'index.html': '<p>Ready</p>' }, async (frame, { reload }) => {
    await reload()
    assert.equal(await frame.getByText('Ready').evaluate(() => innerWidth), 390)
  }, { width: 390, capture: () => { captured = true } }, trace)
  assert.equal(result, null)
  assert.ok(captured)
  assert.deepEqual(trace, {})
})

test('runtime remains dominant, with only the first built-in error category and srcdoc coordinates', async () => {
  const trace = {}
  const files = { 'index.html': '<script>throw new TypeError("private message")</script>' +
    '<script>throw new Error("another private message")</script><div role="timer">private timer</div>' }
  assert.equal(await diagnose(browser, files, productCases[0].verify, {}, trace), 'runtime')
  assert.equal(trace.runtime.kind, 'TypeError')
  assert.ok(trace.runtime.line > 0 && trace.runtime.column > 0)
  assert.equal(trace.oracle.kind, 'AssertionError')
  assert.match(trace.oracle.source, /^product\.mjs:\d+$/)
  assert.doesNotMatch(JSON.stringify(trace), /private|stack|file:|srcdoc|timer/)
})

test('application-defined error names are not copied', async () => {
  const trace = {}
  const files = { 'index.html': '<script>throw Object.assign(Error("sensitive"),{name:"sensitive"})</script>' }
  assert.equal(await diagnose(browser, files, async () => {}, {}, trace), 'runtime')
  assert.equal(trace.runtime.kind, 'Error')
  assert.doesNotMatch(JSON.stringify(trace), /sensitive/)
})

test('strict locator failure records a fixed oracle file and line, not DOM text or fixture paths', async () => {
  const trace = {}
  const files = { 'index.html': '<p id="total">0</p><button>衬衫</button><button>衬衫</button>' }
  assert.equal(await diagnose(browser, files, longCases[0].verify, {}, trace), 'interaction')
  assert.equal(trace.oracle.kind, 'strict')
  assert.match(trace.oracle.source, /^long\.mjs:\d+$/)
  assert.doesNotMatch(JSON.stringify(trace), /衬衫|stack|file:|button/)
})

test('timeouts outside known oracles omit the filename; a read-only trace cannot change scoring', async () => {
  const files = { 'index.html': '<p>Ready</p>' }
  const verify = frame => frame.getByText('private target').waitFor({ timeout: 100 })
  const trace = {}
  assert.equal(await diagnose(browser, files, verify, {}, trace), 'interaction')
  assert.deepEqual(trace, { oracle: { kind: 'TimeoutError' } })
  assert.equal(await diagnose(browser, files, verify, {}, Object.freeze({})), 'interaction')
})
