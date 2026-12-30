import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const origin = new URL(process.env.BASE_URL || 'http://127.0.0.1:17843').origin
const model = { id: 'planner', model: 'offline-planner', label: '离线模型', protocol: 'chat' }
const proposal = '1. 制作按钮\n2. 校验点击'
const original = '做一个点击计数器'
const files = { 'index.html': '<button onclick="this.textContent=Number(this.textContent)+1">0</button>' }
let browser
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH }) })
after(async () => { await browser?.close() })

async function setup(t) {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  page.setDefaultTimeout(7500)
  const calls = [], errors = []
  page.on('pageerror', err => errors.push(err.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.route('**/*', route => {
    const request = route.request()
    const { origin: site, pathname } = new URL(request.url())
    if (site === origin) {
      if (pathname === '/api/config') return route.fulfill({ json: {
        model: model.model, defaultProvider: model.id, providers: [model], tools: [],
      } })
      if (pathname === '/api/generate' && request.method() === 'POST') {
        const body = request.postDataJSON()
        calls.push(body)
        const result = body.mode === 'plan'
          ? { proposal, files: {}, state: null, reply: '' }
          : { files, state: null, reply: '构建完成' }
        return route.fulfill({ contentType: 'application/x-ndjson',
          body: JSON.stringify({ type: 'done', result }) + '\n' })
      }
      if (!pathname.startsWith('/api/') && request.method() === 'GET') return route.continue()
    }
    errors.push('Unexpected request: ' + request.method() + ' ' + pathname)
    return route.abort()
  })
  await page.goto(origin)
  await page.getByTitle(model.model).waitFor()
  const prompt = page.locator('#idea')
  const send = page.getByTitle('发送需求')
  const view = page.getByRole('button', { name: /查看计划/ })
  const checkpoints = page.locator('.checkpoint')
  const propose = async (value = original) => {
    await page.getByRole('button', { name: '选择模式' }).click()
    await page.getByRole('dialog').getByText('计划', { exact: true }).click()
    await prompt.fill(value)
    await send.click()
    await view.waitFor()
    assert.equal(calls.at(-1).mode, 'plan')
    assert.equal(calls.at(-1).prompt, value)
    assert.ok(!('plan' in calls.at(-1)))
  }
  return { page, calls, prompt, send, view, checkpoints, propose }
}

test('proposing is not a version; reload keeps the proposal, approval builds the edited instructions once', async t => {
  const { page, calls, view, checkpoints, propose } = await setup(t)
  await propose()
  assert.equal(await checkpoints.count(), 0)
  await page.reload()
  await view.click()
  const dialog = page.getByRole('dialog')
  const editor = dialog.getByLabel('编辑计划')
  assert.equal(await editor.inputValue(), proposal)
  assert.equal(await checkpoints.count(), 0)
  const edited = '1. 制作圆形按钮\n2. 点击后数字加 1'
  await editor.fill(edited)
  assert.equal(calls.length, 1)
  await dialog.getByRole('button', { name: '按计划构建' }).click()
  await checkpoints.first().waitFor()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].mode ?? 'build', 'build')
  assert.equal(calls[1].prompt, original)
  assert.equal(calls[1].plan, edited)
  assert.deepEqual(calls[1].files, {})
  const app = page.frameLocator('.stage iframe')
  await app.getByRole('button', { name: '0' }).click()
  await app.getByRole('button', { name: '1' }).waitFor()
  await page.reload()
  await checkpoints.first().waitFor()
  assert.equal(await checkpoints.count(), 1)
  assert.equal(calls.length, 2)
})

test('discard returns the original request without creating a version or starting a paid build', async t => {
  const { page, calls, prompt, view, checkpoints, propose } = await setup(t)
  await propose()
  await view.click()
  await page.getByRole('button', { name: '放弃计划' }).click()
  await view.waitFor({ state: 'detached' })
  assert.equal(await prompt.inputValue(), original)
  assert.equal(await checkpoints.count(), 0)
  assert.equal(calls.length, 1)
})

test('the default mode directly builds without proposal fields or a confirmation step', async t => {
  const { calls, prompt, send, view, checkpoints } = await setup(t)
  await prompt.fill(original)
  await send.click()
  await checkpoints.first().waitFor()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].prompt, original)
  assert.equal(calls[0].mode ?? 'build', 'build')
  assert.ok(!('plan' in calls[0]))
  assert.equal(await view.count(), 0)
})

test('planning an edit uses the current files and keeps the last application available', async t => {
  const { page, calls, prompt, send, view, checkpoints, propose } = await setup(t)
  await prompt.fill(original)
  await send.click()
  await checkpoints.first().waitFor()
  const change = '保留计数功能并调整按钮颜色'
  await propose(change)
  assert.deepEqual(calls[1].files, files)
  assert.equal(await checkpoints.count(), 1)
  await page.frameLocator('.stage iframe').getByRole('button', { name: '0' }).waitFor()
  await view.click()
  await page.getByRole('dialog').getByRole('button', { name: '按计划构建' }).click()
  await checkpoints.nth(1).waitFor()
  assert.equal(calls.length, 3)
  assert.equal(calls[2].prompt, change)
  assert.equal(calls[2].plan, proposal)
  assert.deepEqual(calls[2].files, files)
  assert.equal(await checkpoints.count(), 2)
})
