import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const request = '做一个打卡应用'
const suggestion = '每天点击今天打卡，按钮变成已打卡。'
const checks = [{ title: '今日打卡状态更新', steps: [
  { action: 'click', target: '今天打卡' }, { action: 'visible', target: '已打卡' },
] }]
const old = { 'index.html': '<h1>旧页面</h1>' }
const candidate = { 'index.html': '<button onclick="this.textContent=\'已打卡\'">今天打卡</button>' }
let browser
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH }) })
after(async () => { await browser?.close() })

async function setup(t, width = 1280) {
  const page = await browser.newPage({ viewport: { width, height: 800 } })
  page.setDefaultTimeout(7500)
  const calls = [], errors = []
  page.on('pageerror', error => errors.push(error.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.route('**/api/config', route => route.fulfill({ json: { model: 'offline', tools: [] } }))
  await page.route('**/api/generate', route => {
    const req = route.request()
    const body = req.postDataJSON()
    calls.push(body)
    if (req.method() !== 'POST') return route.abort()
    const result = { files: {}, state: null, reply: '' }
    if (body.mode === 'plan') result.proposal = '1. 增加打卡按钮'
    else if (body.mode === 'goal' && !body.goal) {
      result.checks = checks
      if (body.prompt === request) result.goalSuggestion = suggestion
    } else result.files = body.goal ? candidate : old
    return route.fulfill({ contentType: 'application/x-ndjson', body: JSON.stringify({ type: 'done', result }) + '\n' })
  })
  await page.goto(process.env.BASE_URL || 'http://127.0.0.1:17843')
  const idea = page.locator('#idea')
  const mode = page.getByTitle('选择模式')
  const button = name => page.getByRole('button', { name, exact: true })
  const send = async text => {
    await idea.fill(text)
    await page.getByTitle('发送需求').click()
  }
  return { page, calls, idea, mode, button, send, versions: page.locator('.checkpoint') }
}

async function openGoal(page) {
  await page.getByTitle('更多工具').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('目标', { exact: true }).click()
  return {
    goal: dialog.getByLabel('应用目标', { exact: true }),
    start: dialog.getByRole('button', { name: '开始', exact: true }),
  }
}

test('goal dialog starts a clear request directly from its edited text, even when plan mode was selected', async t => {
  const { page, calls, mode, idea, versions } = await setup(t)
  await mode.click()
  await page.getByRole('dialog').getByText('计划', { exact: true }).click()
  await idea.fill('未提交的草稿')
  const { goal, start } = await openGoal(page)
  assert.equal(await goal.inputValue(), '未提交的草稿')
  const text = suggestion + '\n保留当天的打卡结果。'
  await goal.fill('/目标 ' + text)
  assert.equal(calls.length, 0)
  await start.click()
  await versions.waitFor()
  assert.deepEqual(calls.map(call => [call.mode, call.prompt]), [['goal', text], ['goal', text]])
  assert.equal(calls[0].goal, undefined)
  assert.deepEqual(calls[1].goal, { checks })
  assert.deepEqual(await page.locator('.goal-outcome').allTextContents(), ['通过'])
  assert.equal(await versions.count(), 1)
})

test('mobile goal dialog sends exactly one ambiguous request, persists approval across reload and resumes without replanning', async t => {
  const { page, calls, button, versions } = await setup(t, 360)
  const { goal, start } = await openGoal(page)
  await goal.fill(request)
  assert.equal(calls.length, 0)
  await start.click()
  const confirm = button('确认并构建')
  await confirm.waitFor()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].mode, 'goal')
  assert.equal(calls[0].prompt, request)
  assert.equal(calls[0].goal, undefined)
  assert.equal(await versions.count(), 0)
  await page.reload()
  await confirm.waitFor()
  await page.locator('.goal-intake').getByText(suggestion, { exact: true }).waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.equal(calls.length, 1)
  assert.equal(await versions.count(), 0)
  await confirm.click()
  await versions.waitFor({ state: 'attached' })
  assert.equal(calls.length, 2)
  assert.equal(calls[1].mode, 'goal')
  assert.deepEqual(calls[1].goal, { checks })
  assert.equal(await versions.count(), 1)
})

test('ambiguous /goal waits for approval across reload and builds once with the approved checks', async t => {
  const { page, calls, button, send, versions } = await setup(t)
  await send('/goal ' + request)
  const confirm = button('确认并构建')
  await confirm.waitFor()
  assert.equal(await page.getByRole('dialog', { name: '插件中心' }).count(), 0)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].mode, 'goal')
  assert.equal(calls[0].prompt, request)
  assert.equal(calls[0].goal, undefined)
  assert.equal(await versions.count(), 0)
  await page.reload()
  await confirm.waitFor()
  const intake = page.locator('.goal-intake')
  await intake.getByText(request, { exact: true }).waitFor()
  await intake.getByText(suggestion, { exact: true }).waitFor()
  assert.equal(calls.length, 1)
  assert.equal(await versions.count(), 0)
  await confirm.click()
  await versions.waitFor()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].mode, 'goal')
  assert.ok(calls[1].prompt.includes(request) && calls[1].prompt.includes(suggestion))
  assert.doesNotMatch(calls[1].prompt, /\/goal/)
  assert.deepEqual(calls[1].goal, { checks })
  assert.deepEqual(await page.locator('.goal-outcome').allTextContents(), ['通过'])
  assert.equal(await versions.count(), 1)
})

test('editing a suggestion on mobile only fills the goal draft until explicit resubmission', async t => {
  const { page, calls, idea, mode, button, send, versions } = await setup(t, 360)
  await send('/goal ' + request)
  await button('修改建议').waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await button('修改建议').click()
  await idea.waitFor()
  assert.equal(await idea.inputValue(), suggestion)
  assert.equal(await mode.textContent(), '目标')
  const revised = suggestion + '使用绿色主题。'
  await idea.fill(revised)
  assert.equal(calls.length, 1)
  assert.equal(await versions.count(), 0)
  await idea.press('Enter')
  await versions.waitFor({ state: 'attached' })
  assert.equal(calls.length, 3)
  assert.equal(calls[1].mode, 'goal')
  assert.equal(calls[1].prompt, revised)
  assert.equal(calls[1].goal, undefined)
  assert.deepEqual(calls[2].goal, { checks })
  assert.equal(calls[2].prompt, revised)
})

test('keeping the original request preserves the existing version and does not contaminate plan mode', async t => {
  const { page, calls, idea, mode, button, send, versions } = await setup(t)
  await send('做一个欢迎页')
  await versions.waitFor()
  await send('/goal ' + request)
  await button('保留原需求').waitFor()
  const original = page.frameLocator('.stage iframe').getByText('旧页面')
  await original.waitFor()
  await button('保留原需求').click()
  await idea.waitFor()
  assert.equal(await idea.inputValue(), request)
  assert.equal(calls.length, 2)
  assert.equal(await versions.count(), 1)
  await mode.click()
  await page.getByRole('dialog').getByText('计划', { exact: true }).click()
  await idea.press('Enter')
  await page.getByRole('button', { name: '查看计划' }).waitFor()
  assert.deepEqual(calls.map(call => call.mode ?? 'build'), ['build', 'goal', 'plan'])
  assert.equal(calls[2].prompt, request)
  assert.equal(calls[2].goal, undefined)
  assert.deepEqual(calls[2].files, old)
  await original.waitFor()
  assert.equal(await versions.count(), 1)
})

test('bare /goal switches mode locally; a clear /goal request skips clarification', async t => {
  const { page, calls, idea, mode, send, versions } = await setup(t)
  await idea.fill('/goal')
  await idea.press('Enter')
  await mode.filter({ hasText: '目标' }).waitFor()
  assert.equal(await idea.inputValue(), '')
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.equal(calls.length, 0)
  await send('/goal ' + suggestion)
  await versions.waitFor()
  assert.deepEqual(calls.map(call => [call.mode, call.prompt]), [['goal', suggestion], ['goal', suggestion]])
  assert.equal(calls[0].goal, undefined)
  assert.deepEqual(calls[1].goal, { checks })
  assert.equal(await versions.count(), 1)
})
