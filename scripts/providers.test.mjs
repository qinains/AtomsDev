import {after, before, test} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'

const origin=process.env.BASE_URL || 'http://127.0.0.1:17843'
const providers=[
  {id:'custom',label:'专用代码模型',model:'custom-agent-2',protocol:'anthropic'},
  {id:'flash',label:'快速构建',model:'deepseek-v4-flash',protocol:'chat'},
  {id:'creative',label:'创意工作室',model:'designer-3',protocol:'responses'},
]
let browser
before(async()=>{ browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH}) })
after(async()=>{ await browser?.close() })

async function setup(t,available=providers) {
  const context=await browser.newContext({viewport:{width:360,height:800}})
  context.setDefaultTimeout(5000)
  const page=await context.newPage()
  const requests=[]
  const errors=[]
  const release=Promise.withResolvers()
  page.on('pageerror',err=>errors.push(err.message))
  t.after(async()=>{
    release.resolve()
    await context.close()
    assert.deepEqual(errors,[])
  })
  await context.route('**/api/config',route=>route.fulfill({json:{
    model:providers[1].model,defaultProvider:'flash',tools:[],providers:available,
  }}))
  await page.route('**/api/generate',async route=>{
    const body=route.request().postDataJSON()
    requests.push(body)
    if(requests.length===1) await release.promise
    const result={files:{'index.html':'<h1>成功</h1>'},reply:'生成完成',state:{}}
    await route.fulfill({body:JSON.stringify({type:'done',result})+'\n'})
  })
  await page.goto(origin)
  const picker=page.getByRole('button',{name:'选择模型',exact:true})
  const dialog=page.getByRole('dialog',{name:'选择模型'})
  const option=provider=>dialog.getByRole('button').filter({hasText:provider.label})
  return {page,picker,dialog,option,requests,release}
}

test('model picker reflects server options and submits only the selected ID across turns',async t=>{
  const {page,picker,dialog,option,requests,release}=await setup(t)
  const [custom,flash,creative]=providers
  await picker.click()
  assert.equal(await option(flash).getAttribute('aria-pressed'),'true')
  assert.equal(await option(custom).getAttribute('aria-pressed'),'false')
  assert.match(await option(flash).textContent(),/Chat Completions/)
  assert.match(await option(custom).textContent(),/Anthropic/)
  assert.match(await option(creative).textContent(),/Responses/)
  for(const provider of providers) await option(provider).getByText(provider.model,{exact:true}).waitFor()
  assert.equal(await dialog.locator('input').count(),0)
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await option(custom).click()
  await page.getByTitle(custom.model,{exact:true}).waitFor()
  await page.reload()
  await page.getByTitle(custom.model,{exact:true}).waitFor()
  await page.locator('#idea').fill('创建项目')
  await page.getByTitle('发送需求').click()
  await page.getByTitle('停止生成').waitFor()
  assert.ok(await picker.isDisabled())
  release.resolve()
  await page.locator('.checkpoint').waitFor({state:'attached'})
  await page.getByText('对话',{exact:true}).click()
  await picker.click()
  assert.equal(await option(custom).getAttribute('aria-pressed'),'true')
  await option(creative).click()
  await page.getByTitle('上下文',{exact:true}).click()
  await page.getByText('扩展能力',{exact:true}).click()
  await page.getByRole('dialog').getByText(creative.model,{exact:true}).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('#idea').fill('修改标题')
  await page.getByTitle('发送需求').click()
  await page.locator('.checkpoint').nth(1).waitFor({state:'attached'})
  assert.deepEqual(requests.map(body=>body.providerId),['custom','creative'])
  for(const body of requests) {
    for (const key of ['apiKey','baseURL','model','protocol']) assert.ok(!(key in body))
  }
})

test('single configured provider offers admin setup guidance, never unconfigured alternatives',async t=>{
  const {page,picker,dialog,option}=await setup(t,[providers[1]])
  await picker.click()
  await option(providers[1]).waitFor()
  assert.equal(await dialog.locator('[aria-pressed]').count(),1)
  await dialog.getByText(/管理员/).waitFor()
  const guide=dialog.getByRole('link',{name:'模型配置指南'})
  assert.equal(await guide.getAttribute('href'),'https://github.com/qinains/AtomsDev/blob/main/docs/providers.md')
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  assert.ok(await picker.evaluate(el=>el===document.activeElement))
})

test('a removed saved provider falls back to the currently advertised server default',async t=>{
  const available=[...providers]
  const {page,picker,option}=await setup(t,available)
  await picker.click()
  await option(providers[0]).click()
  await page.getByTitle(providers[0].model,{exact:true}).waitFor()
  available.shift()
  await page.reload()
  await picker.click()
  assert.equal(await option(providers[1]).getAttribute('aria-pressed'),'true')
  assert.equal(await option(providers[0]).count(),0)
})

test('profiles sharing a model remain distinguishable and submit the selected protocol profile',async t=>{
  const [custom,flash,creative]=providers
  const profiles=[{...custom,label:'DeepSeek Messages'},{...flash,label:'DeepSeek Chat'},
    {...creative,label:'DeepSeek Responses'}].map(p=>({...p,model:flash.model}))
  const {page,picker,option,requests,release}=await setup(t,profiles)
  await page.getByTitle(flash.model,{exact:true}).waitFor()
  assert.equal(await picker.textContent(),profiles[1].label)
  await picker.click()
  await option(profiles[2]).click()
  assert.equal(await picker.textContent(),profiles[2].label)
  assert.equal(await picker.getAttribute('title'),flash.model)
  await page.locator('#idea').fill('展示多协议界面')
  release.resolve()
  await page.getByTitle('发送需求').click()
  await page.locator('.checkpoint').waitFor({state:'attached'})
  await page.getByText('对话',{exact:true}).click()
  assert.equal(await picker.textContent(),profiles[2].label)
  await picker.click()
  await option(profiles[0]).click()
  await page.locator('#idea').fill('增加筛选')
  await page.getByTitle('发送需求').click()
  await page.locator('.checkpoint').nth(1).waitFor({state:'attached'})
  assert.deepEqual(requests.map(body=>body.providerId),['creative','custom'])
})

test('reload pins the running provider despite a global change in another tab; only GET resumes',async t=>{
  const [custom,,creative]=providers
  const {page,picker,option,release}=await setup(t)
  const calls=[]
  await page.route('**/api/generate',async route=>{
    const req=route.request()
    const headers=req.headers()
    calls.push({method:req.method(),id:headers['x-run-id'],cursor:headers['x-run-cursor'],
      provider:req.postDataJSON()?.providerId})
    await release.promise
    // The first page may already have torn down its pending POST.
    const result={files:{'index.html':'<h1>接回成功</h1>'},reply:'生成完成',state:{}}
    await route.fulfill({body:JSON.stringify({type:'done',result})+'\n'}).catch(()=>{})
  })
  await picker.click()
  await option(custom).click()
  await page.locator('#idea').fill('保留当前运行模型')
  const started=page.waitForRequest('**/api/generate')
  await page.getByTitle('发送需求').click()
  await started
  await page.waitForURL(/#.+/)
  assert.ok(await picker.isDisabled())
  const other=await page.context().newPage()
  await other.goto(origin)
  await other.getByTitle(custom.model,{exact:true}).click()
  await other.getByRole('button').filter({hasText:creative.label}).click()
  await other.getByTitle(creative.model,{exact:true}).waitFor()
  await other.reload()
  await other.getByTitle(creative.model,{exact:true}).waitFor()

  page.on('dialog',d=>d.accept())
  const resumed=page.waitForRequest('**/api/generate')
  await page.reload()
  assert.equal((await resumed).method(),'GET')
  await page.getByTitle('停止生成').waitFor()
  await page.getByTitle(custom.model,{exact:true}).waitFor()
  assert.ok(await picker.isDisabled())
  assert.equal(await picker.textContent(),custom.model)
  release.resolve()
  await page.locator('.checkpoint').waitFor({state:'attached'})
  await page.frameLocator('.stage iframe').getByText('接回成功').waitFor()
  assert.match(calls[0].id,/^[a-f0-9-]{36}$/)
  assert.deepEqual(calls,[
    {method:'POST',id:calls[0].id,cursor:undefined,provider:custom.id},
    {method:'GET',id:calls[0].id,cursor:'0',provider:undefined},
  ])
})
