import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validChecks } from '../../shared/goal.js'

const start = { action: 'visible', target: '开始' }
const click = { action: 'click', target: '开始' }
const pause = { action: 'visible', target: '暂停' }
const missing = { action: 'absent', target: '开始' }
const fill = { action: 'fill', target: '名称', value: '专注' }
const reload = { action: 'reload', target: '' }
const check = (...steps: unknown[]) => ({ title: '计时器', steps })

test('goal grammar allows independent verifiable checks and manual follow-up', () => {
  assert.ok(validChecks([check(start)]))
  assert.ok(validChecks([check(start, click, missing), check()]))
  assert.ok(validChecks([check(start, fill, missing)]))
  assert.ok(validChecks([check(start, reload, missing)]))
  assert.ok(validChecks([check(fill, click, reload, pause)]))
  assert.ok(validChecks([check({ ...fill, value: 'x'.repeat(160) }, start, click, reload, click, pause)]))
})

test('goal checks reject arbitrary fields, selectors, malformed steps and unverifiable endings', () => {
  for (const bad of [
    null, {}, [], [null], [check()], [check(missing)], [check(start, click)],
    [check(click, missing)], [check(pause, click, missing)], [check(click, start, missing)],
    [check(missing, pause)], [check(start, click, missing, missing)],
    [check({ action: 'execute', target: 'x' }, pause)],
    [check({ ...click, value: 'x' }, pause)], [check({ ...click, script: 'x' }, pause)],
    [{ ...check(start), extra: 'x' }], [check({ ...fill, value: '' }, start)], [check({ ...fill, value: 42 }, start)],
    [check({ action: 'fill', target: '名称' }, start)], [check({ ...fill, value: 'x'.repeat(161) }, start)],
    [check(start, null)], [check({ action: 'reload' }, pause)], [check({ ...start, target: '' })],
    [check({ ...click, target: '#submit' }, pause)], [check({ ...click, target: '.btn:first-child' }, pause)],
    [check({ ...click, target: '[data-id="a"]' }, pause)], [check({ ...click, target: 'button > span' }, pause)],
    [check({ ...start, target: 'a\nb' })], [check({ ...start, target: 'x'.repeat(81) })],
    [{ ...check(start), title: ' ' }], [{ ...check(start), title: 'x'.repeat(81) }],
    [check(...Array(7).fill(start))], Array(6).fill(check(start)),
  ]) assert.equal(validChecks(bad), false, JSON.stringify(bad))
})
