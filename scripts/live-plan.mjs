import {chromium} from 'playwright'
import {randomInt} from 'node:crypto'
import assert from 'node:assert/strict'

// Two paid requests: one read-only proposal and one explicitly approved build.
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
try {
  const page=await browser.newPage({viewport:{width:1366,height:840}})
  page.setDefaultTimeout(20000)
  const actions=[]
  page.on('request',req=>{
    if(req.url().endsWith('/api/generate') && req.method()==='POST') actions.push(req.postDataJSON().mode||'build')
  })
  await page.goto(process.argv[2]||'http://127.0.0.1:17843')
  await page.getByRole('button',{name:'选择模式'}).click()
  await page.getByRole('dialog').getByText('计划',{exact:true}).click()
  await page.locator('#idea').fill('创建极简计数器，初始值 0，页面只有标题、数字和一个“加一”按钮，点击后数值递增。')
  await page.getByTitle('发送需求').click()
  await page.locator('.plan-review, [role=alert]').first().waitFor({timeout:255000})
  assert.deepEqual(await page.locator('[role=alert]').allTextContents(),[])
  assert.equal(await page.locator('.checkpoint').count(),0)
  await page.reload()
  await page.getByRole('button',{name:'查看计划'}).click()
  const plan=page.getByLabel('编辑计划')
  const steps=await plan.inputValue()
  assert.match(steps,/1\..+\n2\./)
  const title='Count-'+randomInt(1000,10000)
  await plan.fill(steps+'\n页面主标题必须原样显示 '+title)
  await page.getByRole('button',{name:'按计划构建'}).click()
  await page.locator('.checkpoint, [role=alert]').first().waitFor({timeout:255000})
  assert.deepEqual(await page.locator('[role=alert]').allTextContents(),[])
  assert.deepEqual(actions,['plan','build'])
  assert.equal(await page.locator('.checkpoint').count(),1)
  const app=page.frameLocator('.stage iframe')
  await app.getByText(title,{exact:false}).first().waitFor()
  await app.getByText('0',{exact:true}).waitFor()
  await app.getByRole('button').first().click()
  await app.getByText('1',{exact:true}).waitFor()
  console.log('Read-only plan, reload, edited title, approved build and counter interaction passed')
} finally {await browser.close()}
