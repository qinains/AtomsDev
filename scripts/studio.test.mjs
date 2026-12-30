import {after, before, test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {chromium} from 'playwright'
import JSZip from 'jszip'

// Exercise the real UI, IndexedDB and sandbox. No model or publication requests.
const origin = process.env.BASE_URL || 'http://127.0.0.1:17843'
const tools = [
  {name:'read_files',label:'按需读取源文件',plugin:false},
  {name:'custom_preview_probe',label:'检查当前预览状态',plugin:true},
]
let browser
before(async()=>{ browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH}) })
after(async()=>{ await browser?.close() })

function result(revision) {
  const files = {
    'index.html': '<!doctype html><title>测试应用</title><h1>版本 ' + revision +
      '</h1><output></output><button>增加</button>',
    'app.js': [
      'const count = document.querySelector("output")',
      'count.value = localStorage.getItem("value") || "0"',
      'document.querySelector("button").onclick = () => {',
      '  count.value = +count.value + 1',
      '  localStorage.setItem("value", count.value)',
      '}',
    ].join('\n'),
  }
  const turns = Array.from({length:revision},(_,i)=>({id:i+1,request:'需求'+(i+1),reply:'完成'}))
  return {files,reply:'完成构建',state:{note:'保留计数器',turns,keep:[revision]}}
}

function success(route,revision) {
  const packets = [
    {type:'plan',tasks:['生成代码','检查应用']},
    {type:'tool',name:'save_project',detail:'index.html'},
    {type:'context',action:'memory',detail:'更新项目记忆'},
    {type:'usage',input:120,output:60,cached:40},
    {type:'done',result:result(revision)},
  ]
  return route.fulfill({contentType:'application/x-ndjson',body:packets.map(v=>JSON.stringify(v)).join('\n')+'\n'})
}

async function setup(t, respond = success, width = 1280) {
  const page = await browser.newPage({viewport:{width,height:800},serviceWorkers:'block'})
  page.setDefaultTimeout(6000)
  const requests = []
  const errors = []
  page.on('pageerror',error=>errors.push(error.message))
  t.after(async()=>{
    await page.close()
    assert.deepEqual(errors,[])
  })
  await page.route('**/api/config', route=>route.fulfill({json:{model:'offline-test',tools}}))
  await page.route('**/api/generate', route=>{
    if(route.request().method()!=='POST') return route.fulfill({status:404,json:{}})
    requests.push(route.request().postDataJSON())
    return respond(route,requests.length)
  })
  await page.goto(origin)
  const input = page.locator('#idea')
  const frame = page.frameLocator('.stage iframe')
  const version = n=>frame.getByText('版本 '+n,{exact:true}).waitFor()
  const send = async prompt=>{
    await input.fill(prompt)
    await page.getByTitle('发送需求').click()
  }
  return {page,input,frame,version,send,requests}
}

test('help and context expose the registered tools, model, renderer and developer guide',async t=>{
  const {page,send,version}=await setup(t,success,360)
  async function checkPanel() {
    const dialog = page.getByRole('dialog')
    const toggle = dialog.getByText('扩展能力',{exact:true})
    assert.equal(await dialog.getByText('custom_preview_probe',{exact:true}).isVisible(),false)
    await toggle.click()
    await dialog.getByText('offline-test',{exact:true}).waitFor()
    await dialog.getByText('html',{exact:true}).waitFor()
    for (const tool of tools) {
      const row = dialog.getByRole('listitem').filter({hasText:tool.name})
      await row.getByText(tool.label,{exact:true}).waitFor()
      await row.getByText(tool.plugin?'扩展':'内置',{exact:true}).waitFor()
    }
    assert.equal(await dialog.getByRole('link',{name:'插件开发指南'}).getAttribute('href'),
      'https://github.com/qinains/AtomsDev/blob/main/docs/plugins.md')
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
    await toggle.click()
    assert.equal(await dialog.getByText('custom_preview_probe',{exact:true}).isVisible(),false)
    await page.keyboard.press('Escape')
  }
  await page.getByTitle('使用帮助').click()
  await checkPanel()
  await send('检查扩展能力')
  await version(1)
  await page.getByTitle('上下文',{exact:true}).click()
  await checkPanel()
})

test('multi-turn preview, persisted application data, working context, restore and ZIP export',async t=>{
  const {page,frame,send,requests,version}=await setup(t)
  await send('制作计数器')
  await version(1)
  await frame.getByRole('button',{name:'增加'}).click()
  await frame.getByText('1',{exact:true}).waitFor()
  await page.waitForFunction(()=>localStorage.length>0)
  await page.reload()
  await frame.getByText('1',{exact:true}).waitFor()
  await send('修改标题')
  await version(2)
  await frame.getByText('1',{exact:true}).waitFor()
  const first = result(1)
  assert.deepEqual(requests,[{prompt:'制作计数器',files:{}},{prompt:'修改标题',files:first.files,state:first.state}])
  await page.getByTitle('上下文',{exact:true}).click()
  await page.getByText('保留计数器',{exact:true}).waitFor()
  await page.getByText('已保留 1 轮 · 已折叠 1 轮').click()
  await page.getByText('需求1',{exact:true}).waitFor()
  assert.equal(await page.locator('.context-line').count(),2)
  await page.keyboard.press('Escape')
  await page.getByTitle('历史版本').click()
  await page.locator('dialog').getByText('恢复',{exact:true}).click()
  await version(1)
  await page.reload()
  await version(1)
  assert.equal(await page.locator('.checkpoint').count(),3)
  await page.getByText('代码',{exact:true}).click()
  await page.getByText('app.js',{exact:true}).click()
  await page.getByTitle('查看原始源码').click()
  assert.equal(await page.locator('code').textContent(),first.files['app.js'])
  const download=page.waitForEvent('download')
  await page.getByTitle('下载源码').click()
  const zip=await JSZip.loadAsync(await readFile(await (await download).path()))
  assert.match(await zip.file('index.html').async('text'),/版本 1/)
  assert.equal(await zip.file('source/app.js').async('text'),first.files['app.js'])
  await send('恢复后修改')
  await page.getByText('预览',{exact:true}).click()
  await version(3)
  assert.deepEqual(requests[2],{prompt:'恢复后修改',files:first.files,state:first.state})
})

test('generation errors and truncated streams keep the previous version; retry reuses the same base',async t=>{
  const {page,send,input,requests,version}=await setup(t,(route,n)=>{
    if(n===2) return route.fulfill({status:429,json:{message:'请求过多'}})
    if(n===3) return route.fulfill({body:'{"type":"status","text":"正在生成"}\n'})
    if(n===4) return route.fulfill({body:'{"type":"error","message":"构建失败"}\n'})
    return success(route,n)
  })
  await send('原应用')
  await version(1)
  await send('尝试修改')
  for (const reason of ['请求过多','生成连接中断','构建失败']) {
    await page.getByRole('alert').filter({hasText:reason}).waitFor()
    await version(1)
    assert.equal(await input.inputValue(),'尝试修改')
    assert.equal(await page.locator('.checkpoint').count(),1)
    await page.getByText('重试',{exact:true}).click()
  }
  await version(5)
  assert.equal(await page.getByRole('alert').count(),0)
  assert.equal(await page.locator('.checkpoint').count(),2)
  assert.deepEqual(requests.slice(1),Array(4).fill(requests[1]))
})

test('cancel restores the pending prompt without accidentally resubmitting or creating a version',async t=>{
  const release = Promise.withResolvers()
  const {page,input,send,version,requests}=await setup(t,async(route,n)=>{
    if(n===2) await release.promise
    return success(route,n)
  })
  t.after(release.resolve)
  await send('基础版本')
  await version(1)
  const started=page.waitForRequest('**/api/generate')
  await send('耗时修改')
  await started
  await page.getByTitle('停止生成').click()
  await page.getByTitle('发送需求').waitFor()
  assert.equal(await input.inputValue(),'耗时修改')
  release.resolve()
  await page.reload()
  await version(1)
  assert.equal(await input.inputValue(),'耗时修改')
  assert.equal(await page.locator('.checkpoint').count(),1)
  assert.equal(requests.length,2)
})

test('mobile create, rename, search, reopen, delete and no horizontal overflow with a long title',async t=>{
  const {page,input,version,requests}=await setup(t,success,320)
  const fits = async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth))
  await page.getByText('个人财务仪表盘',{exact:true}).click()
  assert.match(await input.inputValue(),/Folio/)
  await fits()
  await page.getByTitle('发送需求').click()
  await version(1)
  await fits()
  const name = '自定义项目'+'A'.repeat(75)
  await page.getByTitle('重命名项目').click()
  await page.getByLabel('项目名称').fill(name)
  await page.getByText('保存',{exact:true}).click()
  await page.getByText(name,{exact:true}).waitFor()
  await fits()
  await page.getByText('对话',{exact:true}).click()
  await input.waitFor()
  await fits()
  await page.getByTitle('返回首页').click()
  await page.reload()
  await page.getByText(name,{exact:true}).waitFor()
  await fits()
  await page.getByTitle('查找项目').click()
  await page.getByLabel('搜索项目').fill('不匹配')
  await page.getByText('没有找到匹配的项目。').waitFor()
  await page.getByLabel('搜索项目').fill('自定义')
  await page.locator('dialog').getByText(name,{exact:true}).click()
  await version(1)
  await page.getByTitle('返回首页').click()
  await page.getByTitle('删除项目').click()
  await page.getByText('确认删除',{exact:true}).click()
  await page.locator('.project-card').waitFor({state:'detached'})
  await page.reload()
  await input.waitFor()
  assert.equal(await page.locator('.project-card').count(),0)
  assert.equal(requests.length,1)
})
