// Start AtomsDev first. Only local app assets pass through; no model calls.
// BASE_URL=http://localhost:5173 node --test scripts/preview.test.mjs
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import JSZip from 'jszip'
import { clickPreview } from './preview-actions.mjs'

const origin = new URL(process.env.BASE_URL || 'http://127.0.0.1:17843').origin
let browser
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH }) })
after(async () => { await browser?.close() })

const files = {
  'index.html': `<!doctype html><html><head>
    <link rel="stylesheet" href="styles.css"><script defer src="./app.js"></script>
    </head><body><h1>Counter</h1><output>static</output>
    <button id="add">Add</button><button id="action">Calculate</button>
    <input aria-label="Scratchpad"></body></html>`,
  'styles.css': 'output { color: rgb(17, 91, 128); }',
  'app.js': `const value = document.querySelector('output')
    value.textContent = localStorage.getItem('counter') ?? '0'
    function save(n) {
      localStorage.setItem('counter', n)
      value.textContent = n
    }
    document.querySelector('#add').onclick = () => save(Number(value.textContent) + 1)
    document.querySelector('#action').onclick = () => { throw new Error('Counter render failed') }`,
}
const fixed = { ...files, 'app.js': files['app.js'].replace("throw new Error('Counter render failed')", 'save(0)') }
const state = { turns: [{ id: 1, request: 'Counter', reply: 'Built' }], keep: [1], note: 'Preserve storage' }
const done = (files, reply = 'Built') => ({ type: 'done', result: { files, reply, state } })

async function studio(t, ...responses) {
  const context = await browser.newContext({
    baseURL: origin, viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
  })
  const calls = [], blocked = [], errors = []
  t.after(async () => {
    await context.close()
    assert.deepEqual(blocked, [], 'Unexpected requests (blocked)')
    assert.deepEqual(errors, [], 'Unclaimed browser exceptions')
  })
  await context.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === origin) {
      if (url.pathname === '/api/config') return route.fulfill({ json: { model: 'offline' } })
      if (url.pathname === '/api/generate' && request.method() === 'POST' && responses.length) {
        calls.push(request.postDataJSON())
        const rows = [{ type: 'status', text: 'Assembling fixture' }, responses.shift()]
        return route.fulfill({
          contentType: 'application/x-ndjson',
          body: rows.map(row => JSON.stringify(row) + '\n').join(''),
        })
      }
      if (request.method() === 'GET' && !url.pathname.startsWith('/api/')) return route.continue()
    }
    blocked.push(url.pathname)
    return route.abort()
  })
  const page = await context.newPage()
  page.setDefaultTimeout(7500)
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('/')
  const app = page.frameLocator('.stage iframe')
  const create = async name => {
    await page.getByLabel('应用需求').fill(name)
    await page.getByTitle('发送需求').click()
    await app.getByText('Counter', { exact: true }).waitFor()
    return new URL(page.url()).hash.slice(1)
  }
  return { page, app, calls, create, errors }
}

const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const count = (app, value) => app.locator('output').filter({ hasText: new RegExp('^' + value + '$') }).waitFor()
const key = id => 'atomsdev:preview:v1:' + id
const persisted = (page, id, n) => page.waitForFunction(([key, n]) => {
  const data = localStorage.getItem(key)
  return data && new Map(JSON.parse(data)).get('counter') === String(n)
}, [key(id), n])

test('refresh, reload, static thumbnails, independent project storage and deletion', async t => {
  const { page, app, calls, create } = await studio(t, done(files), done(files))
  const first = await create('First counter')
  await count(app, 0)
  await clickPreview(app, button(app, 'Add'))
  await persisted(page, first, 1)
  await app.getByLabel('Scratchpad').fill('transient')
  const previous = await page.locator('.stage iframe').elementHandle()
  await page.getByTitle('刷新预览').click()
  await previous.waitForElementState('hidden')
  assert.equal(await app.getByLabel('Scratchpad').inputValue(), '')
  await count(app, 1)
  await page.reload()
  await count(app, 1)
  await page.getByTitle('返回首页').click()
  const firstCard = page.getByRole('article').filter({ hasText: 'First counter' })
  const thumbnail = firstCard.locator('iframe')
  await thumbnail.scrollIntoViewIfNeeded()
  assert.equal(await thumbnail.getAttribute('sandbox'), '')
  assert.equal(await thumbnail.getAttribute('inert'), '')
  await thumbnail.contentFrame().getByText('static', { exact: true }).waitFor()
  assert.equal(await thumbnail.contentFrame().locator('script').count(), 0)

  const second = await create('Second counter')
  assert.notEqual(first, second)
  await count(app, 0)
  await clickPreview(app, button(app, 'Add'))
  await button(app, 'Add').click()
  await persisted(page, second, 2)
  await page.getByTitle('返回首页').click()
  await firstCard.getByText('First counter').click()
  await count(app, 1)
  await page.getByTitle('返回首页').click()
  await firstCard.getByTitle('删除项目').click()
  await button(page, '确认删除').click()
  await firstCard.waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(k => localStorage.getItem(k), key(first)), null)
  await page.reload()
  await page.getByText('Second counter').click()
  await count(app, 2)
  assert.equal(calls.length, 2)
})

test('opaque offline app supports local forms, hash links and escaped text on reload', async t => {
  const { page, app, create } = await studio(t, done({
    'index.html': `<h1>Counter</h1>
      <form action="/api/preview-fixture-blocked" method="post"><input aria-label="Note"><button>Save</button></form>
      <output></output><p id="offline"></p>
      <button onclick="document.querySelector('form').submit()">Native submit</button><a href="#end">Read more</a>
      <div style="height:150vh"></div><footer id="end">End</footer>
      <script>
        const output = document.querySelector('output')
        output.textContent = localStorage.note || ''
        document.querySelector('form').onsubmit = () => {
          output.textContent = localStorage.note = document.querySelector('input').value
        }
        fetch('/api/preview-fixture-blocked').catch(() => {
          document.querySelector('#offline').textContent = 'Offline'
        })
      </script>`,
  }))
  const id = await create('Local form')
  assert.equal(await page.locator('.stage iframe').getAttribute('sandbox'), 'allow-scripts allow-forms')
  assert.equal(await app.locator('body').evaluate(() => self.origin), 'null')
  await app.getByText('Offline').waitFor()
  const text = '笔记 ① </script> & <b>literal</b> 📝'
  await app.getByLabel('Note').fill(text)
  await clickPreview(app, button(app, 'Save'))
  await app.getByText(text, { exact: true }).waitFor()
  await page.waitForFunction(k => !!localStorage.getItem(k), key(id))
  await page.reload()
  await app.getByText(text, { exact: true }).waitFor()
  assert.equal(await app.locator('b').count(), 0)
  await app.getByRole('link', { name: 'Read more' }).click()
  assert.ok(await app.locator('#end').evaluate(el => el.getBoundingClientRect().top < innerHeight))
  // Edge can reject the navigation via the parent's frame-src before the
  // child reports form-action. Check both the actual block and the child policy.
  const policy = await app.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')
  assert.match(policy, /(?:^|;\s*)form-action 'none'(?:;|$)/)
  const violation = directive => page.waitForEvent('console', msg =>
    msg.type() === 'error' && msg.text().includes(origin + '/api/preview-fixture-blocked') && directive.test(msg.text()))
  await Promise.all([
    violation(/(?:frame-src|form-action) 'none'/),
    button(app, 'Native submit').click({ noWaitAfter: true }),
  ])
  await page.getByTitle('刷新预览').click()
  await app.getByText(text, { exact: true }).waitFor()
  assert.equal(new URL(page.url()).hash, '#' + id)

  // Without a parent frame policy, the exported app must still block submission.
  const download = page.waitForEvent('download')
  await page.getByTitle('下载源码').click()
  const zip = await JSZip.loadAsync(await readFile(await (await download).path()))
  const standalone = await zip.file('index.html').async('string')
  await page.route(origin + '/form.html', route => route.fulfill({ contentType: 'text/html', body: standalone }))
  await page.goto('/form.html')
  await Promise.all([
    violation(/form-action 'none'/),
    button(page, 'Native submit').click({ noWaitAfter: true }),
  ])
  assert.equal(page.url(), origin + '/form.html')
})

test('real runtime error, failed repair, retry with original context and successful version', async t => {
  const { page, app, create, calls, errors } = await studio(t,
    done(files), { type: 'error', message: 'Fixture interrupted' }, done(fixed, 'Repaired'))
  const id = await create('Recover counter')
  await clickPreview(app, button(app, 'Add'))
  await persisted(page, id, 1)
  const exception = page.waitForEvent('pageerror')
  await button(app, 'Calculate').click()
  assert.match((await exception).message, /Counter render failed/)
  assert.match(errors.shift(), /Counter render failed/)
  await page.locator('.problem').getByText(/Counter render failed/).waitFor()
  await button(page, 'AI 修复').click()
  await page.getByRole('alert').getByText('Fixture interrupted').waitFor()
  assert.equal(await page.locator('.checkpoint').count(), 1)
  assert.match(calls[1].prompt, /不可信.*\n.*Counter render failed/)
  assert.deepEqual(calls[1].files, files)
  assert.deepEqual(calls[1].state, state)
  await button(app, 'Add').click()
  await persisted(page, id, 2)
  await button(page, '重试').click()
  await page.getByText('Repaired', { exact: true }).waitFor()
  assert.deepEqual(calls[2], calls[1])
  assert.equal(await page.locator('.checkpoint').count(), 2)
  assert.equal(await page.locator('.problem').count(), 0)
  await count(app, 2)
  await clickPreview(app, button(app, 'Calculate'))
  await count(app, 0)
  await persisted(page, id, 0)
  await page.reload()
  await count(app, 0)
  assert.equal(calls.length, 3)
})

test('device sizes, fullscreen and source tree preserve live DOM; ZIP matches viewed files and runs independently', async t => {
  const { page, app, create } = await studio(t, done(files))
  const id = await create('Export counter')
  const scratch = app.getByLabel('Scratchpad')
  await scratch.fill('only in the current DOM')
  await clickPreview(app, button(app, 'Add'))
  await persisted(page, id, 1)
  for (const [device, width] of [['手机',390], ['平板',768]]) {
    await page.getByTitle(device + '预览').click()
    assert.equal((await page.locator('.stage iframe').boundingBox()).width, width)
  }
  await page.getByTitle('桌面预览').click()
  await page.getByTitle('全屏').click()
  await page.getByTitle('退出全屏').click()
  await button(page, '代码').click()
  const sources = page.locator('.sources')
  const tree = sources.getByRole('navigation', { name: '项目文件' })
  const folder = button(tree, 'source')
  const entry = tree.getByTitle('source/index.html', { exact: true })
  const path = sources.locator('.source-path')
  const code = sources.locator('pre code')
  await code.locator('.token.tag').first().waitFor()
  assert.equal(await code.locator('script,button,input').count(), 0)
  assert.match(await code.textContent(), /\n  <body>\n    <h1>Counter<\/h1>/)
  await sources.getByTitle('查看原始源码').click()
  assert.equal(await folder.getAttribute('aria-expanded'), 'true')
  assert.equal(await entry.getAttribute('aria-current'), 'true')
  await folder.click()
  assert.equal(await folder.getAttribute('aria-expanded'), 'false')
  await entry.waitFor({ state: 'hidden' })
  assert.equal(await code.textContent(), files['index.html'])
  await folder.click()
  for (const [name, content] of Object.entries(files)) {
    const file = button(tree, name).and(tree.getByTitle('source/' + name, { exact: true }))
    await file.click()
    assert.equal(await file.getAttribute('aria-current'), 'true')
    assert.equal(await path.textContent(), 'source/' + name)
    assert.equal(await code.textContent(), content)
  }
  await sources.getByTitle('收起目录').click()
  await tree.waitFor({ state: 'hidden' })
  assert.equal(await code.textContent(), files['app.js'])
  await sources.getByTitle('展开目录').click()
  await tree.waitFor()
  const config = button(tree, '.editorconfig')
  assert.equal(await config.count(), 0)
  await sources.getByTitle('显示隐藏文件').click()
  await config.click()
  assert.equal(await path.textContent(), '.editorconfig')
  const configText = await code.textContent()
  assert.ok(configText.trim())
  await sources.getByTitle('隐藏点文件').click()
  await config.waitFor({ state: 'hidden' })
  assert.equal(await entry.getAttribute('aria-current'), 'true')
  assert.equal(await path.textContent(), 'source/index.html')
  assert.equal(await code.textContent(), files['index.html'])
  await button(page, '预览').click()
  assert.equal(await scratch.inputValue(), 'only in the current DOM')
  const download = page.waitForEvent('download')
  await page.getByTitle('下载源码').click()
  const file = await download
  assert.equal(file.suggestedFilename(), 'Export counter.zip')
  const zip = await JSZip.loadAsync(await readFile(await file.path()))
  assert.equal(await zip.file('.editorconfig').async('string'), configText)
  for (const [name, content] of Object.entries(files)) {
    assert.equal(await zip.file('source/' + name).async('string'), content)
  }
  const standalone = await zip.file('index.html').async('string')
  assert.doesNotMatch(standalone, /postMessage|only in the current DOM|atomsdev:preview/)
  await page.route(origin + '/standalone.html', route => route.fulfill({ contentType: 'text/html', body: standalone }))
  await page.goto('/standalone.html')
  await count(page, 0)
  await button(page, 'Add').click()
  await count(page, 1)
  assert.equal(await page.locator('output').evaluate(el => getComputedStyle(el).color), 'rgb(17, 91, 128)')
})

test('mobile source tree starts closed and dismisses on selection without widening the page', async t => {
  const { page, create } = await studio(t, done(files))
  await page.setViewportSize({ width: 360, height: 800 })
  await create('Mobile counter')
  await button(page, '代码').click()
  const sources = page.locator('.sources')
  const tree = sources.getByRole('navigation', { name: '项目文件' })
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
  await sources.getByTitle('展开目录').waitFor()
  assert.ok(await tree.isHidden())
  await sources.getByTitle('展开目录').click()
  await tree.waitFor()
  assert.ok(await fits())
  await page.keyboard.press('Escape')
  await tree.waitFor({ state: 'hidden' })
  await sources.getByTitle('展开目录').click()
  await button(tree, 'styles.css').click()
  await tree.waitFor({ state: 'hidden' })
  assert.equal(await sources.locator('.source-path').textContent(), 'source/styles.css')
  await sources.locator('pre code .token.property').waitFor()
  assert.match(await sources.locator('pre code').textContent(), /\n  color:/)
  await sources.getByTitle('查看原始源码').click()
  assert.equal(await sources.locator('pre code').textContent(), files['styles.css'])
  assert.ok(await fits())
})

test('a blocked formatter falls back to original source without blocking file navigation', async t => {
  const { page, create } = await studio(t, done(files))
  await create('Offline code')
  await page.route(/source\.worker[^/]*\.(js|ts)(\?.*)?$/, route => route.abort())
  await button(page, '代码').click()
  await page.getByText('已显示原文', { exact: true }).waitFor()
  assert.equal(await page.locator('pre code').textContent(), files['index.html'])
  await button(page, 'app.js').click()
  await page.getByText('已显示原文', { exact: true }).waitFor()
  assert.equal(await page.locator('pre code').textContent(), files['app.js'])
  assert.equal(await page.getByTitle('复制源码').isEnabled(), true)
})
