import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { cases } from './cases.mjs'

let browser
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH }) })
after(async () => { await browser?.close() })

async function check(id, html) {
  const page = await browser.newPage()
  page.setDefaultTimeout(750)
  try {
    const src = html.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    await page.setContent('<iframe sandbox="allow-scripts allow-forms" srcdoc="' + src + '"></iframe>')
    await cases.find(item => item.id === id).verify(page.frameLocator('iframe'))
  } finally {
    await page.close()
  }
}

test('only revision requires a second generation', () => {
  assert.deepEqual(cases.map(item => item.id), ['counter', 'list', 'revision'])
  assert.deepEqual(cases.filter(item => item.followup).map(item => item.id), ['revision'])
  for (const item of cases) assert.ok(item.prompt.trim())
})

test('counter rejects static numbers and a broken reset even when all expected numbers are present', async () => {
  const app = `<div role="status" id="amount">0</div>
    <button onclick="amount.textContent++">加一</button>
    <button onclick="amount.textContent=0">清零</button><p>0</p><p>1</p><p>2</p>`
  await check('counter', app)
  await assert.rejects(check('counter', app.replace('amount.textContent++', '')))
  await assert.rejects(check('counter', app.replace('amount.textContent=0', '')))
})

test('list rejects clearing all rows or replacing the previous item', async () => {
  const app = `<form><input><button>添加</button></form><ul></ul>
    <script>
      const list = document.querySelector('ul')
      const input = document.querySelector('input')
      document.querySelector('form').onsubmit = event => {
        event.preventDefault()
        const row = document.createElement('li')
        row.textContent = input.value
        const remove = document.createElement('button')
        remove.textContent = '删除'
        remove.onclick = () => row.remove()
        row.append(remove)
        list.append(row)
      }
    </script>`
  await check('list', app)
  await assert.rejects(check('list', app.replace('row.remove()', 'list.replaceChildren()')))
  await assert.rejects(check('list', app.replace('list.append(row)', 'list.replaceChildren(row)')))
})

test('revision requires both operations to update the same balance after the change', async () => {
  const app = `<output id="balance">30</output>
    <button onclick="balance.value=Number(balance.value)-7">买票</button>
    <button onclick="balance.value=Number(balance.value)+20">充值</button>`
  await check('revision', app)
  await assert.rejects(check('revision', app.replace('-7', '-1')))
  await assert.rejects(check('revision', app.replace('+20', '+0')))
})
