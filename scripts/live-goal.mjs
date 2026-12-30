import {chromium} from 'playwright'
import {randomInt} from 'node:crypto'
import assert from 'node:assert/strict'

// Starts two or three paid stages. No model mocks or injected application code.
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
try {
  const page=await browser.newPage({viewport:{width:1440,height:940}})
  page.setDefaultTimeout(15000)
  const calls=[]
  page.on('request',req=>{
    if(!req.url().endsWith('/api/generate') || req.method()!=='POST') return
    const {mode,goal}=req.postDataJSON()
    calls.push({mode,goal})
    console.log(goal?.findings?'repair':goal?'build':'plan',goal?.checks.length??'')
  })
  await page.goto(process.argv[2]||'http://127.0.0.1:17843')
  await page.getByTitle('选择模式').click()
  await page.getByRole('dialog').getByText('目标',{exact:true}).click()
  const title='Goal-'+randomInt(1000,10000)
  await page.locator('#idea').fill('创建计数器，只需要标题 '+title+'、一个独立的数字和一个按钮。验收标准：初始单独显示 0；点击“加一”按钮，数字变为 1；刷新后仍显示 1。')
  await page.getByTitle('发送需求').click()
  await page.locator('.checkpoint, .goal-paused, [role=alert]').first().waitFor({timeout:800000})
  assert.deepEqual(await page.locator('[role=alert]').allTextContents(),[])
  assert.equal(await page.locator('.checkpoint').count(),1)
  assert.ok(calls.length===2 || calls.length===3)
  assert.ok(calls.every(c=>c.mode==='goal'))
  assert.ok(calls[1].goal.checks.some(c=>c.steps.some(s=>s.action==='click')))
  if(calls.length===3) {
    assert.deepEqual(calls[2].goal.checks,calls[1].goal.checks)
    assert.ok(calls[2].goal.findings.some(f=>f.status==='fail'))
  }
  const findings=await page.locator('.goal-outcome').allTextContents()
  console.log('Final checks:',findings)
  assert.equal(findings.length,calls[1].goal.checks.length)
  assert.ok(findings.every(f=>f==='通过'))
  const app=page.frameLocator('.stage iframe')
  await app.getByText(title,{exact:true}).waitFor()
  await app.getByText('0',{exact:true}).waitFor()
  await app.getByText('加一',{exact:true}).click()
  await app.getByText('1',{exact:true}).waitFor()
  await page.waitForFunction(()=>Object.keys(localStorage).some(k=>k.startsWith('atomsdev:preview:v1:')))
  const count=calls.length
  await page.reload()
  await app.getByText('1',{exact:true}).waitFor()
  await page.locator('.checkpoint').waitFor()
  assert.deepEqual(await page.locator('.goal-outcome').allTextContents(),findings)
  assert.equal(calls.length,count)
  console.log(title,'verified, fresh interaction 0 -> 1, reload retained 1 and one version')
  if(process.env.DOC_SHOTS) {
    await page.locator('.goal-check summary').first().click()
    await page.screenshot({path:'docs/goal.png'})
  }
} finally { await browser.close() }
