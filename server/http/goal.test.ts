import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import type { GoalCheck } from '../../shared.js'
import { providerRegistry } from '../providers.js'
import { RunLimits } from './limits.js'
import { studioServer } from './app.js'

const checks: GoalCheck[] = [
  { title: '新增任务', steps: [
    { action: 'fill', target: '输入任务', value: '买牛奶' },
    { action: 'click', target: '保存' },
    { action: 'visible', target: '买牛奶' },
  ] },
  { title: '视觉风格', steps: [] },
]
const findings = [{ status: 'fail', detail: '未显示任务' }, { status: 'manual', detail: '人工确认' }]
const files = { 'index.html': '<p>Candidate</p>' }

test('goal gateway rejects malformed stages before quota, charges three stages separately and replays successful requests', async t => {
  const calls: unknown[] = []
  const server = studioServer({
    providers: providerRegistry({ DEEPSEEK_API_KEY: 'fixture' }), timeout: 1000, trustProxy: false,
    limits: new RunLimits({ concurrent: 1, hourly: 3, daily: 3 }),
  }, async ({ mode, goal, files: current }) => {
    calls.push({ mode, goal, files: current })
    return goal ? { files, reply: '候选版本', state: {} } : { checks, files: {}, reply: '', state: null }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close() })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const feedback = (nonce: string, body: string) => fetch('http://127.0.0.1:' + address.port + '/api/generate/preview', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-run-id': randomUUID(), 'x-probe-id': nonce }, body,
  })
  assert.equal((await feedback('bad-id', '{}')).status, 400)
  assert.equal((await feedback(randomUUID(), 'invalid')).status, 409)
  const post = (body: object, id: string = randomUUID()) => fetch('http://127.0.0.1:' + address.port + '/api/generate', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-run-id': id },
    body: JSON.stringify({ mode: 'goal', prompt: '任务清单', ...body }),
  })
  for (const payload of [
    { mode: 'plan', goal: { checks } }, { mode: 'build', goal: { checks } }, { plan: '混合模式' },
    { goal: null }, { goal: {} }, { goal: { checks: [] } }, { goal: { checks, other: 1 } },
    { goal: { checks, findings } }, { files, goal: { checks, findings: [] } },
    { files: { 'app.js': 'init()' }, goal: { checks, findings } },
    { files, goal: { checks, findings: [{ status: 'fail', detail: ' ' }, findings[1]] } },
    { files, goal: { checks, findings: [findings[0], { status: 'pass', detail: 'manual passed' }] } },
    { files, goal: { checks, findings: [findings[0]] } },
    { files, goal: { checks, findings: [{ status: 'pass', detail: 'ok' }, findings[1]] } },
    { files, goal: { checks, findings: [{ status: 'fake', detail: 'ok' }, findings[1]] } },
    { files, goal: { checks, findings: [{ status: 'fail', detail: 'x'.repeat(501) }, findings[1]] } },
    { files, goal: { checks, findings: [{ ...findings[0], code: 'anything' }, findings[1]] } },
  ]) assert.equal((await post(payload)).status, 400, JSON.stringify(payload))
  assert.deepEqual(calls, [])
  const id = randomUUID()
  const planning = await (await post({}, id)).text()
  assert.match(planning, /"checks"/)
  assert.equal(await (await post({}, id)).text(), planning)
  for (const body of [{ goal: { checks } }, { files, goal: { checks, findings } }]) {
    assert.match(await (await post(body)).text(), /候选版本/)
  }
  assert.deepEqual(calls, [
    { mode: 'goal', goal: undefined, files: {} },
    { mode: 'goal', goal: { checks }, files: {} },
    { mode: 'goal', goal: { checks, findings }, files },
  ])
  assert.equal((await post({})).status, 429)
})
