import {chromium} from 'playwright'
import assert from 'node:assert/strict'

// Live regression: short prompts must still produce a working countdown, not just a styled shell.
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
try {
  const page = await browser.newPage({viewport:{width:1440,height:900}})
  page.setDefaultTimeout(10000)
  await page.goto(process.argv[2] || 'http://127.0.0.1:17843')
  await page.locator('#idea').fill('你好，我做一个番茄时钟')
  await page.getByTitle('发送需求').click()
  await page.locator('.checkpoint, [role=alert]').first().waitFor({timeout:255000})
  const error = await page.locator('[role=alert]').allTextContents()
  assert.deepEqual(error,[])
  const app = page.frameLocator('.stage iframe')
  const body = app.locator('body')
  const clock = async()=> (await body.innerText()).replace(/\s/g,'').match(/\d{1,2}[:：]\d{2}/)?.[0]
  const before = await clock()
  assert.ok(before,'no clock found')
  await app.getByRole('button',{name:/开始|启动|start|play/i}).first().click()
  await page.waitForTimeout(2400)
  const after = await clock()
  assert.ok(after)
  assert.notEqual(before,after)
  await app.getByRole('button',{name:/暂停|停止|pause/i}).first().click()
  const paused = await clock()
  await page.waitForTimeout(1600)
  assert.equal(await clock(),paused)
  assert.deepEqual(await page.locator('.problem').allTextContents(),[])
  console.log('Live timer passed:',{before,after,paused})
} finally {
  await browser.close()
}
