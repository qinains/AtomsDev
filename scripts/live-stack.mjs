import {chromium} from 'playwright'
import {readFile} from 'node:fs/promises'
import {randomInt} from 'node:crypto'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import {selectTarget} from './select-target.mjs'

// One real generation per invocation. Inspect the downloaded archive; never
// run generated source outside the studio sandbox.
const target=process.argv[3]
assert.ok(['expo','react'].includes(target),'Usage: node scripts/live-stack.mjs URL expo|react')
const native=target==='expo'
const path=native?'app/index.tsx':'src/App.tsx'
const title='Count-'+randomInt(1000,10000)
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
try {
  const page=await browser.newPage({viewport:{width:1440,height:900}})
  page.setDefaultTimeout(20000)
  const calls=[]
  page.on('request',req=>{
    if(req.url().endsWith('/api/generate') && req.method()==='POST') calls.push(req.postDataJSON().target)
  })
  await page.goto(process.argv[2])
  await selectTarget(page,target)
  const stack=native?'请使用 React Native 的 Pressable 和 Text。':'请从 @/components/ui/button 引入 Button，使用 Tailwind。'
  await page.locator('#idea').fill(stack+'做极简计数器，仅显示标题 '+title+'、一个独立的数字 0 和一个文字为“加一”的按钮，点击后数字递增。不需要其他内容。')
  await page.getByTitle('发送需求').click()
  await page.locator('.checkpoint, [role=alert]').first().waitFor({timeout:255000})
  assert.deepEqual(await page.locator('[role=alert]').allTextContents(),[])
  const app=page.frameLocator('.stage iframe')
  await app.getByText(title,{exact:true}).waitFor()
  await app.getByText('0',{exact:true}).waitFor()
  await app.getByText('加一',{exact:true}).click()
  await app.getByText('1',{exact:true}).waitFor()
  await page.getByRole('button',{name:'代码',exact:true}).click()
  const source=await page.locator('pre code').textContent()
  assert.match(source,native?/from ['"]react-native['"]/:/@\/components\/ui\/button/)
  const download=page.waitForEvent('download')
  await page.getByTitle('下载源码').click()
  const zip=await JSZip.loadAsync(await readFile(await (await download).path()))
  assert.equal(await zip.file(path).async('string'),source)
  for(const name of ['package.json','README.md','tsconfig.json','index.html',...(native?
    ['app/_layout.tsx','app.json','.npmrc']:['src/main.tsx','src/components/ui/button.tsx','src/index.css','offline.html'])]) {
    assert.ok(zip.file(name),name+' missing')
  }
  assert.deepEqual(calls,[target])
  console.log(target,title,'generated, clicked 0 -> 1, verified source and ZIP',path,source.length,'characters')
} finally { await browser.close() }
