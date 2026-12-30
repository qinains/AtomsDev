import {chromium} from 'playwright'
import assert from 'node:assert/strict'

// One paid build. Cut the browser network, resume, then reload during the same run.
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
try {
  const page=await browser.newPage({viewport:{width:1366,height:840}})
  const requests=[]
  const isRun=req=>req.url().endsWith('/api/generate')
  page.on('request',req=>{
    if(isRun(req)) requests.push({method:req.method(),id:req.headers()['x-run-id'],cursor:req.headers()['x-run-cursor']})
  })
  await page.goto(process.argv[2]||'http://127.0.0.1:17843')
  await page.locator('#idea').fill('请制作有开始、暂停和重置按钮的中文番茄钟，显示剩余时间，使用深蓝色主题。')
  await page.getByTitle('发送需求').click()
  await page.locator('.step-label').first().waitFor({timeout:30000})
  const resumed=page.waitForResponse(r=>isRun(r.request()) && r.request().method()==='GET')
  await page.context().setOffline(true)
  await page.waitForTimeout(1200)
  await page.context().setOffline(false)
  const response=await resumed
  assert.ok(response.ok())
  assert.ok(Number(response.request().headers()['x-run-cursor'])>0)
  if(!await page.locator('.checkpoint').count()) {
    await page.reload()
  }
  await page.locator('.checkpoint, [role=alert]').first().waitFor({timeout:255000})
  assert.deepEqual(await page.locator('[role=alert]').allTextContents(),[])
  assert.equal(await page.locator('.checkpoint').count(),1)
  assert.equal(requests.filter(r=>r.method==='POST').length,1)
  assert.ok(requests[0].id && requests.every(r=>r.id===requests[0].id))
  console.log('Reconnected original run:',requests.map(r=>r.method+':'+(r.cursor??'initial')).join(' → '))
} finally { await browser.close() }
