import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { strToU8, zipSync } from 'fflate'

// A one-page, ASCII-only PDF with a real xref table. Never fetch test files.
function pdf(text) {
  const stream = Array.isArray(text)
    ? 'BT /F1 1 Tf 10 190 Td 1.4 TL ' + text.map(line => '(' + line + ') Tj T*').join(' ') + ' ET'
    : text ? 'BT /F1 14 Tf 40 170 Td (' + text + ') Tj ET' : ''
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let doc = '%PDF-1.4\n'
  let xref = 'xref\n0 6\n0000000000 65535 f \n'
  objects.forEach((value, i) => {
    xref += String(doc.length).padStart(10, '0') + ' 00000 n \n'
    doc += (i + 1) + ' 0 obj\n' + value + '\nendobj\n'
  })
  return Buffer.from(doc + xref + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + doc.length + '\n%%EOF')
}

function office(name, entries) {
  const xml = Object.fromEntries(Object.entries(entries).map(([path, text]) => [path, strToU8(text)]))
  return { name, mimeType: 'application/octet-stream', buffer: Buffer.from(zipSync(xml)) }
}

test('local PDF worker, empty-page hint, Office structure, and extracted-only attachments', async t => {
  const origin = new URL(process.env.BASE_URL || 'http://127.0.0.1:17843').origin
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ serviceWorkers: 'block' })
  page.setDefaultTimeout(12_000)
  const blocked = [], workers = [], errors = []
  page.on('worker', worker => workers.push(worker.url()))
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === origin) {
      if (url.pathname === '/api/config') return route.fulfill({ json: { model: 'offline' } })
      if (url.pathname === '/api/generate' && request.method() === 'POST') {
        return route.fulfill({ contentType: 'application/x-ndjson',
          body: JSON.stringify({ type: 'done', result: { files: { 'index.html': '<h1>OK</h1>' }, reply: 'Built', state: null } }) + '\n' })
      }
      if (request.method() === 'GET' && !url.pathname.startsWith('/api/')) return route.continue()
    }
    blocked.push(url.pathname)
    return route.abort()
  })
  await page.goto(origin)
  const input = page.locator('input[type=file]').first()
  const chip = page.locator('.attachment-chip')
  await input.setInputFiles({ name: 'blank.pdf', mimeType: 'application/pdf', buffer: pdf('') })
  await page.getByText(/截图/).first().waitFor()
  assert.equal(await chip.count(), 0)

  const dense = Array.from({ length: 110 }, (_, i) => String(i) + 'x'.repeat(120))
  await input.setInputFiles({ name: 'dense.pdf', mimeType: 'application/pdf', buffer: pdf(dense) })
  await chip.waitFor()
  await page.getByLabel('应用需求').fill('保留 PDF 换行和截断提示')
  const denseSent = page.waitForRequest(r => r.method() === 'POST' && r.url() === origin + '/api/generate')
  await page.getByTitle('发送需求').click()
  const [document] = (await denseSent).postDataJSON().attachments
  assert.equal(document.text, dense.join('\n').slice(0, 12000))
  assert.equal(document.truncated, true)
  await page.locator('.checkpoint').waitFor()
  await page.goto(origin)

  const slide = text => '<s xmlns:a="urn:a"><a:p><a:r><a:t>' + text + '</a:t></a:r></a:p></s>'
  await input.setInputFiles([
    { name: 'requirements.pdf', mimeType: 'application/pdf', buffer: pdf('Local PDF text') },
    office('notes.docx', {
      'word/document.xml': '<w:d xmlns:w="urn:w"><w:p><w:r><w:t>产品</w:t></w:r><w:r><w:t>需求</w:t></w:r></w:p><w:p><w:t>布局</w:t></w:p></w:d>',
      'word/media/ignored.xml': '<x>NOT_FOR_UPLOAD</x>',
    }),
    office('deck.pptx', { 'ppt/slides/slide10.xml': slide('Tenth'), 'ppt/slides/slide2.xml': slide('Second') }),
    office('data.xlsx', {
      'xl/sharedStrings.xml': '<sst><si><r><t>销售</t></r><r><t>额</t></r></si></sst>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42</v></c><c r="C1" t="inlineStr"><is><t>元</t></is></c></row></sheetData></worksheet>',
    }),
  ])
  await chip.nth(3).waitFor()
  await page.getByLabel('应用需求').fill('请使用附件内容')
  const sent = page.waitForRequest(r => r.method() === 'POST' && r.url() === origin + '/api/generate')
  await page.getByTitle('发送需求').click()
  const { attachments } = (await sent).postDataJSON()
  assert.equal(attachments.length, 4)
  for (const item of attachments) {
    assert.equal(item.kind, 'text')
    assert.deepEqual(Object.keys(item).sort(), ['kind', 'name', 'text'])
  }
  const byName = name => attachments.find(item => item.name === name).text
  assert.equal(byName('requirements.pdf'), 'Local PDF text')
  assert.equal(byName('notes.docx'), '产品需求\n布局')
  assert.match(byName('deck.pptx'), /Second[\s\S]+Tenth/)
  assert.match(byName('data.xlsx'), /销售额\t42\t元/)
  assert.ok(workers.some(url => url.includes('pdf.worker') && new URL(url).origin === origin))
  assert.deepEqual(blocked, [])
  assert.deepEqual(errors, [])
})
