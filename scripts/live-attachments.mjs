import {chromium} from 'playwright'
import {randomInt} from 'node:crypto'
import assert from 'node:assert/strict'

// One paid build. Neither the file names nor the prompt disclose the test values.
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
try {
  const page=await browser.newPage({viewport:{width:1366,height:850}})
  page.setDefaultTimeout(20000)
  const origin=process.argv[2]||'http://127.0.0.1:17843'
  await page.goto(origin)
  if(process.argv[3]) {
    await page.getByRole('button',{name:'选择模型'}).click()
    await page.getByRole('dialog').getByText(process.argv[3],{exact:true}).click()
  }
  const value=String(randomInt(100000,1000000))
  const title='Lime-'+randomInt(100,1000)
  const encoded=await page.evaluate(code=>{
    const canvas=document.createElement('canvas')
    canvas.width=1800
    canvas.height=480
    const ctx=canvas.getContext('2d')
    ctx.fillStyle='white'
    ctx.fillRect(0,0,1800,480)
    ctx.fillStyle='black'
    ctx.font='bold 230px monospace'
    ctx.fillText(code,380,320)
    return canvas.toDataURL('image/jpeg').split(',')[1]
  },value)
  await page.locator('input[type=file]').setInputFiles([
    {name:'reference.jpg',mimeType:'image/jpeg',buffer:Buffer.from(encoded,'base64')},
    {name:'title.md',mimeType:'text/markdown',buffer:Buffer.from('# '+title)},
  ])
  await page.locator('.attachment-chip').nth(1).waitFor()
  await page.locator('#idea').fill('创建极简号码牌网页。页面主标题原样使用 Markdown 文件里的标题，下面大字显示图片中的连续六位数字，不要加空格，提供一个按钮用于隐藏或显示号码。')
  await page.getByTitle('发送需求').click()
  await page.locator('.checkpoint, [role=alert]').first().waitFor({timeout:255000})
  assert.deepEqual(await page.locator('[role=alert]').allTextContents(),[])
  const body=page.frameLocator('.stage iframe').locator('body')
  await body.filter({hasText:value}).waitFor()
  assert.ok((await body.innerText()).includes(title),'missing title from document')
  assert.equal(await page.locator('.attachment-chip').count(),0)
  console.log('Read document title and six digits from image:',process.argv[3]||'default')
} finally {await browser.close()}
