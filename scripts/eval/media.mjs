import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { createServer } from 'vite'

const sales = [['青岛', '茶杯', 130], ['大连', '书签', 75], ['青岛', '花瓶', 35], ['大连', '扇子', 91]]
const button = (frame, name) => frame.getByRole('button', { name, exact: true })

function workbook() {
  const ns = 'http://schemas.openxmlformats.org/'
  const spreadsheet = ns + 'spreadsheetml/2006/main'
  const relations = ns + 'officeDocument/2006/relationships'
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
  const link = (kind, path) => strToU8(`<Relationships xmlns="${ns}package/2006/relationships">
    <Relationship Id="rId1" Type="${relations}/${kind}" Target="${path}"/></Relationships>`)
  const rows = [['门店', '商品', '销量'], ...sales].map((row, i) => {
    const cells = row.map((value, j) => {
      const ref = 'ABC'[j] + (i + 1)
      return typeof value === 'number' ? `<c r="${ref}"><v>${value}</v></c>`
        : `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`
    })
    return `<row r="${i+1}">${cells.join('')}</row>`
  })
  return zipSync({
    '[Content_Types].xml': strToU8(`<Types xmlns="${ns}package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${mime}sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${mime}worksheet+xml"/></Types>`),
    '_rels/.rels': link('officeDocument', 'xl/workbook.xml'),
    'xl/workbook.xml': strToU8(`<workbook xmlns="${spreadsheet}" xmlns:r="${relations}">
      <sheets><sheet name="销量" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': link('worksheet', 'worksheets/sheet1.xml'),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet xmlns="${spreadsheet}"><sheetData>${rows.join('')}</sheetData></worksheet>`),
  })
}

async function spreadsheet(browser) {
  const cacheDir = await mkdtemp(join(tmpdir(), 'atoms-sheet-'))
  const page = await browser.newPage()
  let vite
  try {
    vite = await createServer({ cacheDir, configFile: false, appType: 'custom',
      server: { host: '127.0.0.1', port: 0, hmr: false }, optimizeDeps: { include: ['fflate'], noDiscovery: true } })
    await vite.listen()
    const url = vite.resolvedUrls.local[0]
    await page.route(url, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
    await page.goto(url)
    return await page.evaluate(async data => {
      const { readDocument } = await import('/src/attachments/documents.ts')
      return [await readDocument(new File([new Uint8Array(data)], '销量.xlsx'))]
    }, [...workbook()])
  } finally {
    await page.close()
    await vite?.close()
    await rm(cacheDir, { recursive: true, force: true })
  }
}

async function dashboard(frame) {
  for (const store of [null, '青岛', '大连', '全部']) {
    if (store) await button(frame, store).click()
    const rows = sales.filter(([city]) => !store || store === '全部' || city === store)
    const total = rows.reduce((sum, row) => sum + row[2], 0)
    const value = frame.getByRole('status')
    await value.filter({ hasText: new RegExp('^\\s*' + total + '\\s*$') }).waitFor()
    assert.equal((await value.innerText()).trim(), String(total))
    for (const row of sales) {
      await frame.getByRole('cell', { name: row[1], exact: true }).waitFor({ state: rows.includes(row) ? 'visible' : 'hidden' })
    }
  }
}

async function reference(browser, saveReference) {
  const page = await browser.newPage({ viewport: { width: 900, height: 460 } })
  try {
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
      body{margin:0;height:100vh;background:#f0e9d8;display:grid;place-items:center;font:20px sans-serif;color:#243f3c}
      main{display:flex;width:760px;height:316px;background:#fffdf6;border-radius:26px;overflow:hidden}
      aside{position:relative;width:334px;background:linear-gradient(#f09570,#ffd48b)}
      svg{position:absolute;inset:0}strong{position:relative;display:inline-block;margin:26px;color:#332c36;letter-spacing:3px}
      section{padding:48px}h1{font-size:44px;margin:0}p{margin:14px 0 42px}
      button{border:none;background:#205248;color:white;border-radius:32px;padding:14px 40px;font:bold 20px sans-serif}
    </style><main><aside><svg viewBox="0 0 334 316"><circle cx="211" cy="139" r="67" fill="#fff1ba"/>
      <path d="M0 176L84 111L210 204L334 139V316H0" fill="#aa584c"/>
      <path d="M0 220Q92 259 220 181T334 190V316H0" fill="#396e67"/>
      <path d="M0 206Q99 183 217 261L334 208V316H0" fill="#1e403f"/></svg><strong>山野计划</strong></aside>
      <section><h1>落日音乐会</h1><p>松林草坪</p><button>预约座位</button></section></main>`)
    const png = await page.screenshot({ type: 'png' })
    await saveReference?.(png)
    return [{ kind: 'image', name: '参考图.png', dataURL: 'data:image/png;base64,' + png.toString('base64') }]
  } finally { await page.close() }
}

async function card(frame) {
  const text = label => frame.getByText(label, { exact: true })
  const book = button(frame, '预约座位')
  const [left, title, venue, action] = await Promise.all([text('山野计划'), text('落日音乐会'), text('松林草坪'), book]
    .map(async node => { await node.waitFor(); return node.boundingBox() }))
  assert.ok(left.x + left.width < title.x, '插画标签应位于活动标题左侧')
  assert.ok(title.y < venue.y && venue.y < action.y && left.x + left.width < action.x, '右侧依次显示标题、场地和按钮')
  await book.click()
  await button(frame, '已预约').click()
  await book.waitFor()
}

export const mediaCases = [
  {
    id: 'spreadsheet',
    prompt: '根据附件制作销量看板网页。初始显示所有记录，以“全部”和各门店原名为按钮文字，点选后只显示对应数据。用 HTML 表格列出筛选后的记录，每件商品原名单独放在 td 中。当前销量之和用唯一的 role="status" 元素显示，里面只放数字。',
    attachments: spreadsheet,
    verify: dashboard,
  },
  {
    id: 'vision', vision: true,
    prompt: '根据参考图制作可交互的活动卡片网页，复刻原图的插画、配色和相对布局。保留所有原始文案，标签、标题、地点都用独立的可见文字。点击原图中的预约按钮后，按钮文字改为“已预约”，再点恢复原文。',
    attachments: reference,
    verify: card,
    manual: '人工对照参考图检查插画、配色、字体和间距；自动检查仅覆盖文案、相对布局与按钮交互，不代表像素级还原。',
  },
]
