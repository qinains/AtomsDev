import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright'
import {clickPreview} from './preview-actions.mjs'

// Explicit opt-in: one real goal and one ordinary follow-up, no fixture or retries.
if(!process.argv.includes('--live')) {
  console.log('Use node scripts/live-regression.mjs --live [URL]. Uses 3-4 generation tasks.')
  process.exit(0)
}
const url=process.argv[3]??'http://127.0.0.1:17843'
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
try {
  const page=await browser.newPage({viewport:{width:1440,height:940}})
  page.setDefaultTimeout(12000)
  const calls=[]
  page.on('request',req=>{
    if(req.url().endsWith('/api/generate') && req.method()==='POST') {
      const {providerId,mode,goal}=req.postDataJSON()
      calls.push({providerId,mode:mode??'build',checks:goal?.checks,at:Date.now()})
    }
  })
  const configured=page.waitForResponse(r=>r.url().endsWith('/api/config'))
  await page.goto(url)
  const {defaultProvider}=await (await configured).json()
  await page.getByRole('button',{name:'选择模型'}).and(page.locator(':enabled')).waitFor()
  const checkpoint=async n=>{
    await page.locator('.checkpoint').nth(n-1).or(page.locator('.goal-paused,.goal-approval,.budget-paused,[role=alert]')).first()
      .waitFor({timeout:800000})
    assert.equal(await page.locator('.checkpoint').count(),n,'Expected a completed version, not a paused or failed task')
  }
  if(process.env.DOC_SHOTS) {
    await page.evaluate(()=>document.fonts.ready)
    await page.screenshot({path:'docs/home.png'})
  }
  await page.getByRole('button',{name:'体验自动验收'}).click()
  assert.equal(calls.length,0)
  await page.getByTitle('发送需求').click()
  await checkpoint(1)
  assert.ok(calls.length===2 || calls.length===3)
  assert.ok(calls.every(c=>c.mode==='goal'))
  const checks=calls[1].checks
  assert.ok(checks.some(check=>check.steps.some(step=>step.action==='click')))
  if(calls.length===3) assert.deepEqual(calls[2].checks,checks)
  assert.ok((await page.locator('.goal-outcome').allTextContents()).every(t=>t==='通过'))
  const app=page.frameLocator('.stage iframe')
  const text=s=>app.getByText(s,{exact:true})
  const click=name=>clickPreview(app,app.getByRole('button',{name,exact:true}))
  await text('0').waitFor()
  await click('+1')
  await text('1').waitFor()
  await page.reload()
  await text('1').waitFor()
  await page.getByRole('button',{name:'选择模型'}).and(page.locator(':enabled')).waitFor()
  const first=calls.length
  console.log('V1:',defaultProvider,checks.length,'checks, user click 0 -> 1 -> reload 1')
  // The shared demo has a rolling three-task limit. Don't retry a paid POST.
  if(first===3) await delay(Math.max(0,calls[0].at+62000-Date.now()))
  await page.locator('#idea').fill('新增一个文字为「清零」的按钮，点击后数字变为 0。保留「+1」、当前存储键和刷新记忆。')
  await page.getByTitle('发送需求').click()
  await checkpoint(2)
  assert.equal(calls.length,first+1)
  assert.equal(calls.at(-1).mode,'build')
  // An omitted ID also resolves to the server's declared default.
  assert.ok(calls.every(c=>(c.providerId??defaultProvider)===defaultProvider))
  const report=page.getByRole('region',{name:'历史验收'})
  await report.getByText(/^历史验收 · [1-5] 项通过$/).waitFor()
  await report.locator('summary').click()
  await text('1').waitFor()
  await click('清零')
  await text('0').waitFor()
  if(process.env.DOC_SHOTS) await page.screenshot({path:'docs/regression.png'})
  await click('+1')
  await text('1').waitFor()
  await page.reload()
  await text('1').waitFor()
  await report.getByText(/^历史验收 · [1-5] 项通过$/).waitFor()
  assert.equal(calls.length,first+1)
  console.log('V2:',await report.locator('summary').innerText(),'1 -> 0 -> 1 -> reload 1;',calls.length,'POSTs')
} finally {
  await browser.close()
}
