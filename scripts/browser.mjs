import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import JSZip from 'jszip'

// Live opt-in test: pays for two generations. Use a fresh browser profile.
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
try {
  const page = await browser.newPage({viewport:{width:1440,height:900}})
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(process.argv[2] || 'http://127.0.0.1:17843')
  if (process.env.DOC_SHOTS) {
    await page.locator('.model[title="deepseek-flash"]').waitFor()
    await page.evaluate(()=>document.fonts.ready)
    await page.screenshot({path:'docs/home.png',fullPage:true})
  }
  const turn = async (prompt,version) => {
    await page.locator('#idea').fill(prompt)
    await page.getByTitle('发送需求').click()
    await page.locator('.checkpoint, [role=alert]').nth(version-1).waitFor({timeout:255000})
    assert.equal(await page.locator('[role=alert]').count(),0)
    console.log('Version',version,'ready.')
  }
  await turn('设计一款精致的蓝色中文喝水计数器。只做单一功能，初始 0 杯，有一个名称为「喝一杯」的按钮，每点击一次数字加 1，用 localStorage 保存次数。当前数字用 <output id="cups"> 仅显示整数。',1)
  const app = page.frameLocator('.stage iframe')
  const read = async n=>app.locator('#cups').filter({hasText:new RegExp('^\\s*'+n+'\\s*$')}).waitFor()
  await read(0)
  await app.getByRole('button',{name:/喝一杯/}).first().click()
  await read(1)
  await page.waitForFunction(()=>Object.keys(localStorage).length>0)
  await page.reload()
  await read(1)
  await turn('保留已有功能、样式、存储键和 #cups 元素。新增文字为「清零」的按钮，点击立即归零，不弹窗。',2)
  await read(1)
  await app.getByRole('button',{name:/清零/}).first().click()
  await read(0)
  await page.getByTitle('上下文',{exact:true}).click()
  await page.locator('.context-line').first().waitFor()
  if (process.env.DOC_SHOTS) await page.screenshot({path:'docs/context.png'})
  await page.keyboard.press('Escape')
  if (process.env.DOC_SHOTS) await page.screenshot({path:'docs/workspace.png'})
  await page.getByTitle('历史版本').click()
  await page.locator('dialog').getByText('恢复',{exact:true}).click()
  await page.locator('.checkpoint').nth(2).waitFor()
  await page.reload()
  await read(0)
  assert.equal(await app.getByText('清零').count(),0)
  await page.locator('.switch').getByText('代码').click()
  await page.locator('code').waitFor()
  const download = page.waitForEvent('download')
  await page.getByTitle('下载源码').click()
  const zip = await JSZip.loadAsync(await readFile(await (await download).path()))
  assert.ok(zip.file('index.html') && zip.file('source/index.html'))
  await page.getByTitle('返回首页').click()
  await page.getByText('最近项目').first().waitFor()
  await page.setViewportSize({width:390,height:844})
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  assert.deepEqual(errors,[])
  console.log('Live browser: interaction, storage, revision, context, rollback, ZIP, mobile width OK.')
} finally {
  await browser.close()
}
