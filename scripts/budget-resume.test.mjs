import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright'
import { selectTarget } from './select-target.mjs'

const origin = new URL(process.env.BASE_URL || 'http://127.0.0.1:17843').origin
const providers = ['first', 'second'].map(id => ({ id, label: id, model: 'offline-' + id, protocol: 'chat' }))
const prompt = '做一个点按后显示已保存的按钮'
const checks = [{ title: '点击保存后可见反馈', steps: [
  { action: 'click', target: '保存' }, { action: 'visible', target: '已保存' },
] }]
const base = { files: { 'index.html': '<p>原始版本</p>' }, state: { turns: [], keep: [], note: '保留原始版本' } }
const final = { files: { 'index.html': '<button onclick="this.textContent=\'已保存\'">保存</button>' } }
const checkpoint = () => ({ id: randomUUID(), expiresAt: Date.now() + 900_000, steps: 7 })
const stream = (...events) => ({
  contentType: 'application/x-ndjson', body: events.map(event => JSON.stringify(event) + '\n').join(''),
})
const done = (result = final) => stream({ type: 'done', result: { files: {}, state: null, reply: '', ...result } })
const paused = checkpoint => stream(
  { type: 'usage', input: 100, cached: 40, output: 10 },
  { type: 'delta', text: '尚未交付的中间结果' },
  { type: 'error', code: 'budget', message: checkpoint ? '本轮已达预算上限。' : '请拆分需求后重试。', checkpoint },
)
let browser
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH }) })
after(async () => { await browser?.close() })

async function setup(t, replies, width = 1280) {
  const page = await browser.newPage({ viewport: { width, height: 800 }, serviceWorkers: 'block' })
  page.setDefaultTimeout(10_000)
  const calls = [], released = [], errors = []
  page.on('pageerror', error => errors.push(error.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.route('**/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin === origin) {
      if (url.pathname === '/api/config') return route.fulfill({ json: {
        model: providers[0].model, defaultProvider: providers[0].id, providers, tools: [],
      } })
      if (url.pathname === '/api/generate') {
        if (req.method() === 'DELETE' && req.headers()['x-checkpoint-id']) {
          released.push(req.headers()['x-checkpoint-id'])
          return route.fulfill({ status: 204 })
        }
        calls.push({ method: req.method(), id: req.headers()['x-run-id'], body: req.postDataJSON() })
        const reply = replies.shift()
        if (reply) return route.fulfill(await reply).catch(() => {})
      } else if (req.method() === 'GET' && !url.pathname.startsWith('/api/')) return route.continue()
    }
    errors.push('Unexpected request: ' + req.method() + ' ' + url.pathname)
    return route.fulfill({ status: 400, json: {} })
  })
  await page.goto(origin)
  await page.getByTitle(providers[0].model).waitFor()
  const panel = page.locator('.budget-paused')
  const resume = panel.getByRole('button', { name: '从断点继续', exact: true })
  const discard = panel.getByRole('button', { name: '放弃断点', exact: true })
  const versions = page.locator('.checkpoint')
  const idea = page.locator('#idea')
  const send = async (value = prompt) => {
    await idea.fill(value)
    await page.getByTitle('发送需求').click()
  }
  const reopen = async () => {
    await panel.waitFor()
    const count = calls.length
    await page.reload()
    await panel.waitFor()
    assert.equal(calls.length, count, 'a paused checkpoint must not reconnect or submit on load')
  }
  return { page, calls, released, panel, resume, discard, versions, idea, send, reopen }
}

function continuation(start, next, point) {
  assert.equal(start.method, 'POST')
  assert.equal(next.method, 'POST')
  assert.match(next.id, /^[a-f0-9-]{36}$/)
  assert.notEqual(next.id, start.id)
  assert.notEqual(next.id, point.id)
  assert.deepEqual(next.body, { ...start.body, continueFrom: point.id })
}

test('a loop pause explains its reason after reload and waits for explicit continuation', async t => {
  const point = { ...checkpoint(), reason: 'repeated_read', steps: 3 }
  const { calls, panel, resume, versions, send, reopen } = await setup(t, [paused(point), done()])
  await send()
  await reopen()
  await panel.getByText('构建已暂停 · 连续重复读取').waitFor()
  assert.equal(calls.length, 1)
  await resume.click()
  await versions.waitFor()
  continuation(calls[0], calls[1], point)
})

test('budget pause keeps the last delivered app; continuation restores files, state, target, provider and attachment', async t => {
  const point = checkpoint()
  const { page, calls, panel, resume, versions, send, reopen } = await setup(t, [done(base), paused(point), done()])
  await selectTarget(page, 'web')
  await send('做一个欢迎页')
  await versions.waitFor()
  await page.locator('input[type=file]').setInputFiles({
    name: 'style.md', mimeType: 'text/markdown', buffer: Buffer.from('使用绿色按钮'),
  })
  await page.locator('.attachment-chip').waitFor()
  await send()
  await panel.waitFor()
  assert.equal(await panel.getByLabel('断点原需求').inputValue(), prompt)
  assert.ok(!await panel.getByLabel('断点原需求').isEditable())
  assert.equal(await panel.locator('time').getAttribute('datetime'), new Date(point.expiresAt).toISOString())
  assert.match(await panel.innerText(), /占用 1 次生成额度/)
  assert.equal(calls[1].body.providerId, 'first')
  assert.equal(calls[1].body.target, 'web')
  assert.deepEqual(calls[1].body.files, base.files)
  assert.deepEqual(calls[1].body.state, base.state)
  assert.equal(calls[1].body.attachments[0].text, '使用绿色按钮')
  await page.evaluate(() => localStorage.setItem('atomsdev.provider', 'second'))
  await reopen()
  await page.frameLocator('.stage iframe').getByText('原始版本').waitFor()
  assert.equal(await versions.count(), 1)
  await resume.click()
  await versions.nth(1).waitFor()
  continuation(calls[1], calls[2], point)
  await page.reload()
  await page.frameLocator('.stage iframe').getByText('保存').waitFor()
  assert.equal(await panel.count(), 0)
  assert.equal(await versions.count(), 2)
  assert.equal(calls.length, 3)
})

test('two clicks authorize only one new POST; a refresh in flight reattaches to that run by GET', async t => {
  const gate = Promise.withResolvers()
  t.after(() => gate.resolve(done()))
  const point = checkpoint()
  const { page, calls, resume, versions, send } = await setup(t, [paused(point), gate.promise, done()])
  await send()
  const posted = page.waitForRequest(r => r.url().endsWith('/api/generate') && r.method() === 'POST' && !!r.postDataJSON().continueFrom)
  await resume.evaluate(button => { button.click(); button.click() })
  await posted
  await page.reload()
  await versions.waitFor()
  gate.resolve(done())
  assert.deepEqual(calls.map(call => call.method), ['POST', 'POST', 'GET'])
  continuation(calls[0], calls[1], point)
  assert.equal(calls[2].id, calls[1].id)
  assert.equal(await versions.count(), 1)
})

test('a second pause requires fresh consent, replaces the checkpoint and counts each segment exactly once', async t => {
  const first = checkpoint(), second = { ...checkpoint(), steps: 14 }
  const success = stream({ type: 'usage', input: 25, cached: 5, output: 7 },
    { type: 'done', result: { ...final, state: null, reply: '已完成' } })
  const { page, calls, resume, versions, send, reopen } = await setup(t, [paused(first), paused(second), success])
  await send()
  await resume.click()
  await reopen()
  assert.equal(calls.length, 2)
  assert.equal(await versions.count(), 0)
  continuation(calls[0], calls[1], first)
  await resume.click()
  await versions.waitFor()
  assert.equal(calls.length, 3)
  continuation(calls[1], calls[2], second)
  assert.equal(await versions.count(), 1)
  await page.getByTitle('上下文', { exact: true }).click()
  for (const [label, expected] of [['累计输入', '225'], ['其中命中缓存', '85'], ['累计输出', '27'], ['模型调用', '3']]) {
    const row = page.getByRole('dialog').locator('dl div').filter({ hasText: label })
    assert.equal(await row.locator('dd').textContent(), expected)
  }
})

test('a terminal budget error without a checkpoint does not offer a phantom continuation', async t => {
  const { page, calls, panel, versions, idea, send } = await setup(t, [paused(undefined)])
  await send()
  await page.getByRole('alert').getByText(/拆分需求/).waitFor()
  assert.equal(await panel.count(), 0)
  assert.equal(await versions.count(), 0)
  assert.equal(await idea.inputValue(), prompt)
  assert.equal(calls.length, 1)
})

test('resuming a plan build keeps the approved edits without another proposal or approval', async t => {
  const point = checkpoint()
  const { page, calls, resume, versions, send, reopen } = await setup(t, [
    done({ proposal: '1. 增加按钮' }), paused(point), done(),
  ])
  await page.getByTitle('选择模式').click()
  await page.getByRole('dialog').getByText('计划', { exact: true }).click()
  await send()
  await page.getByRole('button', { name: '查看计划' }).click()
  const approved = '1. 增加保存按钮\n2. 点击后变成已保存'
  await page.getByLabel('编辑计划').fill(approved)
  await page.getByRole('button', { name: '按计划构建' }).click()
  await reopen()
  assert.equal(await versions.count(), 0)
  await resume.click()
  await versions.waitFor()
  assert.equal(calls.length, 3)
  assert.equal(calls[0].body.mode, 'plan')
  assert.equal(calls[1].body.plan, approved)
  continuation(calls[1], calls[2], point)
})

for (const stage of ['building', 'repairing']) {
  test('goal ' + stage + ' keeps its exact acceptance data; no partial candidate or second planner', async t => {
    const point = checkpoint()
    const broken = { 'index.html': '<button>保存</button>' }
    const replies = [done({ checks })]
    if (stage === 'repairing') replies.push(done({ files: broken }))
    const { page, calls, panel, resume, versions, send, reopen } = await setup(t, [...replies, paused(point), done()])
    await send('/goal ' + prompt)
    await reopen()
    assert.match(await panel.innerText(), stage === 'repairing' ? /修复已暂停/ : /构建已暂停/)
    assert.equal(await versions.count(), 0)
    assert.equal(await page.locator('.stage iframe').count(), 0)
    const before = calls.at(-1)
    assert.equal(before.body.mode, 'goal')
    assert.deepEqual(before.body.goal.checks, checks)
    if (stage === 'repairing') {
      assert.equal(before.body.goal.findings[0].status, 'fail')
      assert.deepEqual(before.body.files, broken)
    } else assert.equal(before.body.goal.findings, undefined)
    await resume.click()
    await versions.waitFor()
    assert.equal(calls.length, stage === 'repairing' ? 4 : 3)
    continuation(before, calls.at(-1), point)
    assert.deepEqual(await page.locator('.goal-outcome').allTextContents(), ['通过'])
    assert.equal(await versions.count(), 1)
  })
}

test('mobile quota rejection preserves the checkpoint and requires another explicit continuation', async t => {
  const point = checkpoint()
  const { page, calls, panel, resume, versions, send, reopen } = await setup(t, [
    paused(point), { status: 429, json: { message: '当前额度不足' } }, done(),
  ], 360)
  await send()
  await panel.waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await resume.click()
  await page.getByText(/当前额度不足/).first().waitFor()
  await reopen()
  assert.equal(calls.length, 2)
  assert.equal(await versions.count(), 0)
  await resume.click()
  await versions.waitFor({ state: 'attached' })
  assert.equal(calls.length, 3)
  continuation(calls[0], calls[1], point)
  continuation(calls[0], calls[2], point)
})

for (const action of ['discard', 'expired', 'gone']) {
  test(action + ' checkpoint returns the editable draft without a full retry', async t => {
    const point = checkpoint()
    const { page, calls, released, panel, discard, resume, versions, idea, send, reopen } = await setup(t, [
      paused(point), { status: 410, json: { code: 'checkpoint_expired', message: '断点已失效' } },
    ])
    await send()
    await panel.waitFor()
    if (action === 'expired') {
      await page.clock.setFixedTime(new Date(point.expiresAt + 1000))
      await reopen()
      assert.ok(await resume.isDisabled())
    }
    if (action === 'gone') {
      await resume.click()
      await page.getByText(/断点已失效/).first().waitFor()
      assert.ok(await resume.isDisabled())
    }
    const deletion = page.waitForRequest(r => r.method() === 'DELETE')
    await discard.click()
    await deletion
    await panel.waitFor({ state: 'detached' })
    assert.equal(await idea.inputValue(), prompt)
    assert.ok(await idea.isEditable())
    await page.reload()
    await page.getByTitle('发送需求').waitFor()
    assert.equal(await panel.count(), 0)
    assert.equal(await versions.count(), 0)
    assert.equal(calls.length, action === 'gone' ? 2 : 1)
    assert.deepEqual(released, [point.id])
    if (action === 'gone') continuation(calls[0], calls[1], point)
  })
}
