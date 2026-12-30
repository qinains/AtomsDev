import assert from 'node:assert/strict'
import { validChecks } from '../shared/goal.ts'

// Two paid, read-only goal plans. Never start a build or approve a suggestion.
const origin = new URL(process.argv[2] || 'http://127.0.0.1:17843').origin
for (const [prompt, needsApproval] of [
  ['做一个习惯打卡应用', true],
  ['初始显示 0，点击「记录一次」后变成 1，刷新后仍显示 1。', false],
]) {
  const response = await fetch(origin + '/api/generate', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'goal', prompt, files: {} }),
    signal: AbortSignal.timeout(255000),
  })
  assert.equal(response.status, 200)
  const packets = (await response.text()).split('\n').filter(Boolean).map(line => JSON.parse(line))
  const final = packets.at(-1)
  assert.equal(final.type, 'done', final.message)
  const { files, checks, goalSuggestion } = final.result
  assert.deepEqual(files, {})
  assert.ok(validChecks(checks))
  console.log(prompt, '→', goalSuggestion || '直接构建', checks.map(check => check.title))
  if (needsApproval) assert.ok(goalSuggestion?.trim(), 'Expected a suggestion before building')
  else assert.equal(goalSuggestion, undefined, 'A clear goal should not require confirmation')
}
