import {after, before, test} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'

const origin = process.env.BASE_URL || 'http://127.0.0.1:17843'
let browser
before(async()=>{ browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH}) })
after(async()=>{ await browser?.close() })

async function setup(t) {
  const page=await browser.newPage({serviceWorkers:'block'})
  page.setDefaultTimeout(4500)
  const errors=[]
  const requests=[]
  page.on('pageerror',err=>errors.push(err.message))
  t.after(async()=>{
    await page.close()
    assert.deepEqual(errors,[])
  })
  await page.route('**/api/generate',route=>{
    const {prompt}=route.request().postDataJSON()
    requests.push(prompt)
    if(prompt==='故障请求') return route.fulfill({status:429,json:{message:'请求过多'}})
    const result={files:{'index.html':'<h1>成功</h1>'},reply:'完成',state:{}}
    return route.fulfill({body:JSON.stringify({type:'done',result})+'\n'})
  })
  await page.goto(origin)
  const input=page.locator('#idea')
  const send=page.getByTitle('发送需求')
  const home=page.getByTitle('返回首页')
  const notice=page.getByRole('status').filter({hasText:'离线'})
  const offline=async value=>{
    await page.context().setOffline(value)
    await notice.waitFor({state:value?'visible':'hidden'})
  }
  const draft=async expected=>{
    await page.waitForFunction(value=>document.getElementById('idea')?.value===value,expected)
  }
  return {page,input,send,home,offline,draft,requests}
}

test('offline drafts survive reconnect and reload, never auto-send, and clear after submission',async t=>{
  const {page,input,send,home,offline,draft,requests}=await setup(t)
  await input.fill('构建')
  await offline(true)
  await input.fill('构建离线记事本')
  assert.ok(await send.isDisabled())
  await input.press('Enter')
  await offline(false)
  assert.ok(await send.isEnabled())
  assert.deepEqual(requests,[])
  await page.reload()
  await draft('构建离线记事本')
  await send.click()
  await page.locator('.checkpoint').waitFor()
  await draft('')
  await offline(true)
  await input.fill('加入本地筛选')
  await offline(false)
  await page.reload()
  await draft('加入本地筛选')
  await input.press('Enter')
  await page.locator('.checkpoint').nth(1).waitFor()
  await page.reload()
  await draft('')
  await home.click()
  await page.reload()
  await draft('')
  assert.deepEqual(requests,['构建离线记事本','加入本地筛选'])
})

test('home and project drafts stay distinct across switches; clearing a draft persists',async t=>{
  const {page,input,send,home,offline,draft,requests}=await setup(t)
  const open=name=>page.locator('.project-card').getByText(name,{exact:true}).click()
  for(const name of ['项目一','项目二']) {
    await input.fill(name)
    await send.click()
    await page.locator('.checkpoint').waitFor()
    await draft('')
    await input.fill(name+'的草稿')
    await home.click()
    await draft('')
  }
  await offline(true)
  await input.fill('首页草稿')
  await open('项目一')
  await draft('项目一的草稿')
  await input.fill('')
  await home.click()
  await draft('首页草稿')
  await open('项目二')
  await draft('项目二的草稿')
  await offline(false)
  await home.click()
  await open('项目一')
  await draft('')
  assert.deepEqual(requests,['项目一','项目二'])
})

test('offline retry is disabled, pending failed request wins on reload over stale draft',async t=>{
  const {page,input,send,offline,draft,requests}=await setup(t)
  await input.fill('故障请求')
  await send.click()
  const retry=page.getByText('重试',{exact:true})
  await retry.waitFor()
  await offline(true)
  assert.ok(await retry.isDisabled())
  await input.fill('未提交的新内容')
  await offline(false)
  await page.reload()
  await draft('故障请求')
  assert.deepEqual(requests,['故障请求'])
})
