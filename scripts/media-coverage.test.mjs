import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { strToU8, zipSync } from 'fflate'

const origin = new URL(process.env.BASE_URL || 'http://127.0.0.1:17843').origin
let browser
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH }) })
after(async () => { await browser?.close() })

async function setup(t, files) {
  const page = await browser.newPage()
  page.setDefaultTimeout(7500)
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.route('**/api/config', route => route.fulfill({ json: { model: 'offline' } }))
  await page.route('**/api/generate', route => {
    if (!files) {
      errors.push('Reading a document must not submit a generation')
      return route.abort()
    }
    const result = { files, reply: 'Built', state: null }
    return route.fulfill({ contentType: 'application/x-ndjson', body: JSON.stringify({ type: 'done', result }) + '\n' })
  })
  await page.goto(origin)
  return page
}

function office(name, entries) {
  const data = Object.fromEntries(Object.entries(entries).map(([path, text]) => [path, strToU8(text)]))
  return { name, mimeType: 'application/octet-stream', buffer: Buffer.from(zipSync(data)) }
}

async function inspect(page, file) {
  await page.locator('input[type=file]').setInputFiles(file)
  const chip = page.locator('.attachment-chip')
  await chip.locator('.attachment-view').click()
  const text = await page.locator('dialog pre').textContent()
  await page.keyboard.press('Escape')
  const truncated = await chip.getByText('已截断').isVisible()
  await chip.getByTitle('移除附件').click()
  return { text, truncated }
}

test('empty or invalid shared-string references keep sparse cells empty; index 0 stays valid', async t => {
  const page = await setup(t)
  const doc = office('sparse.xlsx', {
    'xl/sharedStrings.xml': '<sst><si><t>FIRST</t></si><si><t>SECOND</t></si></sst>',
    'xl/worksheets/sheet1.xml': `<worksheet>
      <row><c r="A1" t="s"/><c r="C1" t="s"><v>0</v></c><c><v>42</v></c></row>
      <row><c t="s"><v>1e0</v></c><c t="s"><v>9</v></c><c t="s"><v>1</v></c></row>
    </worksheet>`,
  })
  assert.deepEqual(await inspect(page, doc), { text: '\t\tFIRST\t42\n\t\tSECOND', truncated: false })
})

for (const kind of ['docx', 'xlsx']) {
  test(kind + ' does not count a synthetic trailing newline against the document budget', async t => {
    const page = await setup(t)
    const full = '字'.repeat(12_000)
    const file = (text, next) => kind === 'docx'
      ? office('data.docx', { 'word/document.xml': '<doc><p><t>' + text + '</t></p><p><t>' + next + '</t></p></doc>' })
      : office('data.xlsx', { 'xl/worksheets/sheet1.xml':
          '<worksheet><row><c t="inlineStr"><is><t>' + text + '</t></is></c></row>' +
          '<row><c t="inlineStr"><is><t>' + next + '</t></is></c></row></worksheet>' })
    const exact = await inspect(page, file(full, ''))
    assert.equal(exact.truncated, false)
    assert.equal(exact.text.length, 12_000)
    for (const oversized of [file(full + 'a', ''), file(full, 'b')]) {
      const clipped = await inspect(page, oversized)
      assert.equal(clipped.truncated, true)
      assert.equal(clipped.text, full)
    }
  })
}

test('malformed XML or a damaged PDF rejects the whole batch and a fresh selection can recover', async t => {
  const page = await setup(t)
  const input = page.locator('input[type=file]')
  const good = office('notes.docx', { 'word/document.xml': '<doc><p><t>ready</t></p></doc>' })
  for (const [file, reason] of [
    [office('invalid.docx', { 'word/document.xml': '<doc><p>oops</doc>' }), /解析文档 XML/],
    [office('empty.pptx', { 'ppt/slides/slide1.xml': '<slide/>' }), /有效文本/],
    [{ name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.6\ninvalid') }, /损坏或加密/],
  ]) {
    await input.setInputFiles([good, file])
    await page.locator('.attachment-error').filter({ hasText: reason }).waitFor()
    assert.equal(await page.locator('.attachment-chip').count(), 0)
  }
  assert.deepEqual(await inspect(page, good), { text: 'ready', truncated: false })
})

test('image encoding retries smaller JPEG sizes and releases native resources on every exit', async t => {
  const page = await setup(t)
  const input = page.locator('input[type=file]')
  const png = await page.evaluate(() => {
    const source = document.createElement('canvas')
    source.width = 2048
    source.height = 1024
    const data = source.toDataURL().split(',')[1]
    const decode = window.createImageBitmap.bind(window)
    const context = HTMLCanvasElement.prototype.getContext
    const encode = HTMLCanvasElement.prototype.toDataURL
    window.attempts = []
    window.createImageBitmap = async file => {
      if (window.failure === 'decode') throw Error('internal decoder error')
      return window.lastBitmap = await decode(file)
    }
    HTMLCanvasElement.prototype.getContext = function (...args) {
      window.lastCanvas = this
      return window.failure === 'context' ? null : context.apply(this, args)
    }
    HTMLCanvasElement.prototype.toDataURL = function (format, quality) {
      window.attempts.push([this.width, this.height, format, quality])
      if (this.width > 960) return 'data:image/jpeg;base64,' + 'A'.repeat(700_000)
      return window.failure === 'encode' ? 'data:,' : encode.call(this, format, quality)
    }
    return data
  })
  const file = { name: 'reference.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }
  const resources = () => page.evaluate(() => [window.lastBitmap.width, window.lastCanvas.width, window.lastCanvas.height])
  await input.setInputFiles(file)
  const image = page.locator('.attachment-chip img')
  await image.evaluate(img => img.decode())
  assert.deepEqual(await image.evaluate(img => [img.naturalWidth, img.naturalHeight]), [960, 480])
  assert.deepEqual(await page.evaluate(() => window.attempts), [
    [1600, 800, 'image/png', undefined], [1600, 800, 'image/jpeg', 0.9],
    [1280, 640, 'image/jpeg', 0.8], [960, 480, 'image/jpeg', 0.8],
  ])
  assert.deepEqual(await resources(), [0, 0, 0])
  await page.getByTitle('移除附件').click()
  for (const [failure, reason] of [['encode', /图片过大/], ['context', /无法处理图片/], ['decode', /解码失败/]]) {
    await page.evaluate(mode => { window.failure = mode }, failure)
    await input.setInputFiles(file)
    await page.locator('.attachment-error').filter({ hasText: reason }).waitFor()
    assert.equal(await page.locator('.attachment-chip').count(), 0)
    if (failure !== 'decode') assert.deepEqual(await resources(), [0, 0, 0])
  }
})

async function build(page, prompt) {
  await page.locator('#idea').fill(prompt)
  await page.getByTitle('发送需求').click()
  await page.locator('.checkpoint').waitFor()
}

test('a document without a body offers repair and code review, not a broken download', async t => {
  const html = '<frameset></frameset>'
  const page = await setup(t, { 'index.html': html })
  await build(page, 'Invalid markup')
  await page.locator('.stage [role=alert]').filter({ hasText: /标准 HTML 文档/ }).waitFor()
  await page.locator('.problem').getByText('AI 修复').waitFor()
  assert.equal(await page.locator('.stage iframe').count(), 0)
  const downloads = []
  page.on('download', file => downloads.push(file.suggestedFilename()))
  const alert = page.waitForEvent('dialog').then(async dialog => {
    await dialog.accept()
    return dialog.message()
  })
  await page.getByTitle('下载源码').click()
  assert.match(await alert, /下载失败/)
  await page.getByRole('button', { name: '代码', exact: true }).click()
  assert.equal(await page.locator('pre code').textContent(), html)
  assert.deepEqual(downloads, [])
})

test('a failed runtime download leaves source available and does not blame app code', async t => {
  const source = 'import React from "react"; export default function App() { return <p>Hi</p> }'
  const page = await setup(t, { 'src/App.tsx': source })
  await page.route('**/reactRuntime*', route => route.abort())
  await page.route('**/reactTemplate*', route => route.abort())
  await build(page, 'Preview offline')
  await page.locator('.stage [role=alert]').filter({ hasText: /预览模块加载失败/ }).waitFor()
  assert.equal(await page.getByText('AI 修复', { exact: true }).count(), 0)
  await page.getByRole('button', { name: '代码', exact: true }).click()
  await page.getByText('模板加载失败，仅显示项目源码').waitFor()
  assert.equal(await page.locator('pre code').textContent(), source)
})

test('unavailable storage leaves the app interactive and export falls back to a safe filename', async t => {
  const html = '<button onclick="localStorage.setItem(\'count\',1);this.textContent=\'Saved\'">Save</button>'
  const page = await setup(t, { 'index.html': html })
  await page.evaluate(() => {
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('atomsdev:preview:')) throw new DOMException('private details', 'QuotaExceededError')
      set.call(this, key, value)
    }
  })
  await build(page, '///???')
  const app = page.frameLocator('.stage iframe')
  await app.getByText('Save', { exact: true }).click()
  await app.getByText('Saved', { exact: true }).waitFor()
  await page.locator('.problem').getByText(/浏览器存储不可用/).waitFor()
  assert.doesNotMatch(await page.locator('.problem').textContent(), /private details/)
  const download = page.waitForEvent('download')
  await page.getByTitle('下载源码').click()
  assert.equal((await download).suggestedFilename(), 'AtomsDev.zip')
  assert.equal(await page.locator('a[download]').count(), 0)
})
