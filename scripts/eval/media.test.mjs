import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { mediaCases } from './media.mjs'

const sheet = mediaCases.find(item => item.id === 'spreadsheet')
const vision = mediaCases.find(item => item.id === 'vision')
let browser
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH }) })
after(async () => { await browser?.close() })

async function check(item, html) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
  page.setDefaultTimeout(750)
  try {
    const src = html.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    await page.setContent('<iframe width="1100" height="800" sandbox="allow-scripts" srcdoc="' + src + '"></iframe>')
    await item.verify(page.frameLocator('iframe'))
  } finally { await page.close() }
}

test('real XLSX becomes a text attachment; no answers are embedded in the prompt', async () => {
  assert.deepEqual(await sheet.attachments(browser), [{
    kind: 'text', name: '销量.xlsx',
    text: '门店\t商品\t销量\n青岛\t茶杯\t130\n大连\t书签\t75\n青岛\t花瓶\t35\n大连\t扇子\t91',
  }])
  assert.doesNotMatch(sheet.prompt, /青岛|大连|331|165|166/)
})

test('filtering requires matching visible rows and the recomputed total', async () => {
  const app = `<button onclick="show('',331)">全部</button><button onclick="show('青岛',165)">青岛</button>
    <button onclick="show('大连',166)">大连</button><output id="total">331</output>
    <table><tr><td>青岛</td><td>茶杯</td></tr><tr><td>青岛</td><td>花瓶</td></tr>
      <tr><td>大连</td><td>书签</td></tr><tr><td>大连</td><td>扇子</td></tr></table>
    <script>function show(store,n){total.value=n;for(const row of document.querySelectorAll('tr'))
      row.hidden=!row.textContent.includes(store)}</script>`
  await check(sheet, app)
  await assert.rejects(check(sheet, app.replace('165', '164')))
  await assert.rejects(check(sheet, app.replace('row.hidden=', 'void ')))
})

test('vision uses an actual local PNG and preserves the same bytes as evidence', async () => {
  assert.equal(vision.vision, true)
  let reference
  const [image] = await vision.attachments(browser, png => { reference = png })
  assert.equal(image.kind, 'image')
  assert.equal(reference.subarray(1, 4).toString(), 'PNG')
  assert.ok(reference.length > 2000 && reference.length < 512 * 1024)
  assert.equal(image.dataURL, 'data:image/png;base64,' + reference.toString('base64'))
  assert.doesNotMatch(vision.prompt, /山野计划|落日音乐会|松林草坪|预约座位/)
})

test('vision oracle rejects a stacked layout, a wrong title and an inert button', async () => {
  const app = `<main style="display:flex;gap:100px"><span>山野计划</span>
    <div><h1>落日音乐会</h1><p>松林草坪</p><button onclick="this.textContent=this.textContent==='已预约'?'预约座位':'已预约'">预约座位</button></div></main>`
  await check(vision, app)
  await assert.rejects(check(vision, app.replace('display:flex', 'display:block')))
  await assert.rejects(check(vision, app.replace('落日音乐会', '午后音乐会')))
  await assert.rejects(check(vision, app.replace('onclick', 'data-action')))
})
