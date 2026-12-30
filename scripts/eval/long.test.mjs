import assert from 'node:assert/strict'
import { before, after, test } from 'node:test'
import { chromium } from 'playwright'
import { longCases } from './long.mjs'

const [memory, repair] = longCases
let browser
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH }) })
after(async () => { await browser?.close() })

async function check(task, files, errors = []) {
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(750)
  page.on('pageerror', error => errors.push(error.name))
  try {
    await page.setContent('<iframe sandbox="allow-scripts" width="900" height="700"></iframe>')
    await page.locator('iframe').evaluate((frame, files) => {
      frame.srcdoc = files['index.html'] + '<script>' + files['app.js'] + '</script>'
    }, files)
    await task.verify(page.frameLocator('iframe'))
    assert.deepEqual(errors, [])
  } finally { await page.close() }
}

const shop = {
  'index.html': `<button onclick="add(13)">衬衫</button><button onclick="add(32)">外套</button>
    <button onclick="add(25)">床单</button><button id="rush">加急</button>
    <button id="delivery">配送</button><button id="member">会员</button>
    <button id="reset">清空</button><output id="pieces">0</output><output id="total">0</output>
    <input type="number" id="cash"><output id="change"></output>`,
  'app.js': `let subtotal=0, count=0, fee=0, shipping=0, discount=0
    function render(){
      pieces.value=count
      total.value=subtotal+fee+shipping-discount
      change.value=cash.value ? Number(cash.value)-Number(total.value) : ''
    }
    function add(price){ count++; subtotal+=price; render() }
    rush.onclick=()=>{ fee=fee?0:8; render() }
    delivery.onclick=()=>{ shipping=shipping?0:5; render() }
    member.onclick=()=>{ discount=discount?0:4; render() }
    reset.onclick=()=>{ subtotal=count=fee=shipping=discount=0; cash.value=''; render() }
    cash.oninput=render`,
}

test('ten-turn order requires the revised item price, stackable services and a remembered per-order discount', async () => {
  assert.equal(memory.id, 'memory')
  assert.equal(memory.followups.length, 9)
  assert.match(memory.prompt, /4/)
  assert.doesNotMatch(memory.followups.join(''), /4/)
  await check(memory, shop)
  await assert.rejects(check(memory, { ...shop, 'index.html': shop['index.html'].replace('add(13)', 'add(12)') }))
  await assert.rejects(check(memory, { ...shop, 'app.js': shop['app.js'].replace('0:4', '0:4*count') }))
  await assert.rejects(check(memory, { ...shop, 'app.js': shop['app.js'].replace('cash.oninput=render', '') }))
})

test('repair seed throws a real runtime error; fixing only the crash or breaking the old behavior does not pass', async () => {
  assert.equal(repair.id, 'repair')
  const errors = []
  await assert.rejects(check(repair, repair.seed, errors))
  assert.deepEqual(errors, ['TypeError'])
  const run = script => check(repair, { ...repair.seed, 'app.js': script })
  const fixed = repair.seed['app.js'].replace('Set(lines())', 'new Set(lines())')
  await run(fixed)
  await assert.rejects(run(fixed.replace('new Set(lines())', 'lines()')))
  await assert.rejects(run(fixed.replace('show(lines())', 'show([...new Set(lines())])')))
})
