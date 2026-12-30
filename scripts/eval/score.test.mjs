import assert from 'node:assert/strict'
import test from 'node:test'
import { compare, summarize } from './score.mjs'

const run = (id, trial, status = 'pass', changes = {}) => ({
  id, trial, status, reason: '', ms: 100, input: 20, output: 10, repairs: 0, ...changes,
})
const report = (...runs) => ({ suite: 'ui-v1', repeats: 2, provider: 'local', model: 'A', runs })

test('effective rates exclude infrastructure failures, token totals include billed errors and never guess missing usage', () => {
  const result = summarize([
    run('counter', 1),
    run('counter', 2, 'fail', { repairs: 2, ms: 120 }),
    run('timer', 1, 'pass', { repairs: 1, ms: 200 }),
    run('timer', 2, 'error', { input: 3, output: null, ms: 9000 }),
  ])
  const { byCase, ...totals } = result
  assert.deepEqual(totals, {
    total: 4, valid: 3, pass: 2, fail: 1, error: 1, passRate: 2/3, firstPassRate: 1/3, repairRate: 2/3,
    p50Ms: 120, p95Ms: 200, input: 63, output: null,
  })
  assert.equal(byCase.counter.passRate, 0.5)
  assert.equal(byCase.counter.output, 20)
  assert.equal(byCase.timer.firstPassRate, 0)
  assert.equal(byCase.timer.passRate, 1)
  assert.equal(byCase.timer.error, 1)
})

test('empty samples have no rates, latency or token estimate; nearest-rank p95 ignores the slowest of twenty', () => {
  for (const runs of [[], [run('a', 1, 'error', { input: null, output: null })]]) {
    const s = summarize(runs)
    for (const field of ['passRate', 'firstPassRate', 'repairRate', 'p50Ms', 'p95Ms', 'input', 'output']) {
      assert.equal(s[field], null)
    }
  }
  const runs = Array.from({ length: 20 }, (_, i) => run('__proto__', i+1, 'pass', { ms: 20-i }))
  const summary = summarize(runs)
  assert.equal(summary.p50Ms, 10)
  assert.equal(summary.byCase.__proto__.p95Ms, 19)
  assert.equal(runs[0].ms, 20)
})

test('per-case regression is not cancelled by another improvement or affected by order and provider changes', () => {
  const before = report(run('counter', 1), run('counter', 2), run('timer', 1, 'fail'), run('timer', 2))
  const after = report(run('timer', 2), run('counter', 2, 'fail'), run('timer', 1), run('counter', 1))
  const diff = compare(before, { ...after, provider: 'other', model: 'B' })
  assert.equal(diff.comparable, true)
  assert.equal(diff.regressed, true)
  assert.deepEqual(diff.regressions, ['counter'])
  assert.deepEqual(diff.improvements, ['timer'])
})

test('higher latency, usage and repair dependence are advisory when product success is unchanged', () => {
  const before = report(run('a', 1), run('a', 2))
  const after = report(run('a', 1, 'pass', { repairs: 1, input: 300, ms: 500 }), run('a', 2))
  const diff = compare(before, after)
  assert.ok(diff.comparable && !diff.regressed)
  const notes = diff.warnings.join(' ')
  assert.match(notes, /p95/)
  assert.match(notes, /input/)
  assert.match(notes, /首轮|修复/)
  assert.deepEqual(compare(before, before).warnings, [])
})

test('a change in runtime or tool availability must be visible when investigating model drift', () => {
  const baseline = {...report(run('a',1),run('a',2)),tools:['read_files'],revision:'one',browser:'100',protocol:'chat'}
  const diff = compare(baseline,{...baseline,tools:[],revision:'two',browser:'101',protocol:'responses'})
  assert.equal(diff.comparable,true)
  for (const key of ['tools','revision','browser','protocol']) assert.ok(diff.warnings.some(w=>w.includes(key)))
})

test('incomplete, duplicated, misaligned or errored reports cannot produce a verdict in either direction', () => {
  const baseline = report(run('a', 1), run('a', 2))
  for (const bad of [
    null, {}, report(), { ...baseline, suite: 'other' }, { ...baseline, repeats: 1, runs: [run('a', 1)] },
    report(run('a', 1)), report(run('b', 1), run('b', 2)), report(run('a', 1), run('a', 1)),
    report(run('a', 1), run('a', 2), run('a', 2)), report(run('a', 0), run('a', 1)),
    report(run('a', 1), run('a', 2, 'error')), report(run('a', 1), run('a', 2, 'skipped')),
  ]) {
    for (const diff of [compare(baseline, bad), compare(bad, baseline)]) {
      assert.ok(!diff.comparable && diff.issues.length)
      assert.equal(diff.regressed, false)
      assert.deepEqual(diff.regressions, [])
    }
  }
  const missing = report(run('a', 1))
  assert.equal(compare(missing, missing).comparable, false)
  const interrupted={...baseline,ids:['a','b']}
  assert.equal(compare(interrupted,interrupted).comparable,false)
})
