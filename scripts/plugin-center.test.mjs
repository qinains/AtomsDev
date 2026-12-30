import {after, before, test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {chromium} from 'playwright'

const origin=new URL(process.env.BASE_URL||'http://127.0.0.1:17843').origin
assert.ok(['localhost','127.0.0.1','[::1]'].includes(new URL(origin).hostname))
const remote='https://raw.githubusercontent.com/example/workflows/main/card.json'
const plugin={
  schema:1,name:'品牌名片',command:'brand',version:'1.0.0',description:'为品牌制作独立展示页面。',
  mode:'plan',template:'为{{brand}}制作首页，风格：{{tone}}。',
  fields:[{key:'brand',label:'品牌',initial:'山林'},{key:'tone',label:'风格',initial:'留白'}],
}
const done=route=>route.fulfill({contentType:'application/x-ndjson',
  body:JSON.stringify({type:'status',text:'正在准备提案'})+'\n'+
    JSON.stringify({type:'done',result:{files:{},reply:'',state:null,plugin}})+'\n'})
const provider={id:'primary',label:'离线模型',model:'plugin-offline',protocol:'chat'}
const button=(root,name)=>root.getByRole('button',{name,exact:true})
let browser
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})})
after(async()=>{await browser?.close()})

async function setup(t,{width=1280,author=done}={}) {
  const page=await browser.newPage({viewport:{width,height:730},serviceWorkers:'block'})
  page.setDefaultTimeout(5000)
  const calls=[],sources=[],errors=[]
  page.on('pageerror',err=>errors.push(err.message))
  t.after(async()=>{
    await page.close()
    assert.deepEqual(errors,[])
  })
  await page.route('**/*',route=>{
    const request=route.request()
    const url=new URL(request.url())
    if(url.href===remote || url.origin===origin && url.pathname.startsWith('/plugins/')) {
      sources.push(url.href)
      return route.fulfill({json:plugin,headers:{'Access-Control-Allow-Origin':'*'}})
    }
    if(url.origin!==origin) {
      errors.push('Unexpected request: '+url.origin)
      return route.abort()
    }
    if(url.pathname==='/api/config') return route.fulfill({json:{
      providers:[provider],defaultProvider:provider.id,model:provider.model,tools:[],
    }})
    if(url.pathname==='/api/generate') {
      if(request.method()==='DELETE') return route.fulfill({json:{}})
      const body=request.postDataJSON()
      calls.push(body)
      return author(route,calls.length)
    }
    return route.continue()
  })
  await page.goto(origin)
  await page.getByTitle(provider.model).waitFor()
  const center=page.getByRole('dialog',{name:'插件中心'})
  const click=name=>button(center,name).click()
  const idea=page.locator('#idea')
  const browse=async()=>{
    await page.getByTitle('更多工具').click()
    await page.getByRole('dialog').getByText('插件中心',{exact:true}).click()
    await center.waitFor()
  }
  const command=async text=>{
    await idea.fill(text)
    await idea.press('Enter')
    await center.waitFor()
  }
  const close=async()=>{
    await page.keyboard.press('Escape')
    await center.waitFor({state:'detached'})
  }
  const editor=center.getByLabel('插件 JSON',{exact:true})
  const installed=center.locator('.plugin-installed')
  return {page,center,click,idea,calls,sources,browse,command,close,editor,installed}
}

test('mobile discovery reads only after consent, previews editable permissions and appends without building',async t=>{
  const {page,center,click,idea,calls,sources,browse,editor,installed}=await setup(t,{width:320})
  await idea.fill('保留原需求')
  await browse()
  assert.equal(await center.getByRole('link').getAttribute('href'),
    'https://github.com/qinains/AtomsDev/blob/main/docs/workflow-plugins.md')
  await center.locator('.plugin-featured button').first().click()
  assert.match(await center.getByLabel('插件链接').inputValue(),/\/plugins\/accessibility\.json$/)
  assert.equal(sources.length,0)
  await click('读取插件')
  await center.getByText(plugin.template,{exact:true}).waitFor()
  await center.getByText(/不会自动发送/).first().waitFor()
  assert.deepEqual(sources,[origin+'/plugins/accessibility.json'])
  assert.ok(await center.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await editor.fill('{')
  await center.getByRole('alert').waitFor()
  assert.ok(await button(center,'确认安装').isDisabled())
  await editor.fill(JSON.stringify({...plugin,mode:'goal'}))
  await click('确认安装')
  await installed.getByText(plugin.name,{exact:true}).waitFor()
  await click('使用')
  await center.getByLabel('品牌',{exact:true}).fill('麦田')
  await center.getByText(/为麦田制作首页/).waitFor()
  assert.equal(await idea.inputValue(),'保留原需求')
  await click('填入草稿')
  await center.waitFor({state:'detached'})
  assert.equal(await idea.inputValue(),'保留原需求\n\n为麦田制作首页，风格：留白。')
  assert.equal(await page.getByTitle('选择模式').textContent(),'目标')
  assert.equal(calls.length,0)
})

test('hand-written JSON installs, exports and updates only on explicit approval; commands survive reload',async t=>{
  const {page,center,idea,click,editor,installed,command,close,browse,calls}=await setup(t)
  await command('/plugin')
  await click('导入插件')
  await click('手写 JSON')
  await editor.fill(JSON.stringify(plugin))
  await click('确认安装')
  const download=page.waitForEvent('download')
  await click('导出 JSON')
  const file=await download
  assert.equal(file.suggestedFilename(),'brand.json')
  assert.deepEqual(JSON.parse(await readFile(await file.path(),'utf8')),plugin)
  await click('编辑')
  const updated={...plugin,version:'1.1.0',template:'{{brand}} · {{tone}}'}
  await editor.fill(JSON.stringify(updated))
  await button(center,'确认更新').waitFor()
  await close()
  await page.reload()
  await command('/brand 新品牌')
  assert.equal(await center.getByLabel('品牌',{exact:true}).inputValue(),'新品牌')
  await center.getByText('为新品牌制作首页，风格：留白。',{exact:true}).waitFor()
  await close()
  await browse()
  await click('编辑')
  await editor.fill(JSON.stringify(updated))
  await click('确认更新')
  await installed.getByText(/1\.1\.0/).waitFor()
  await close()
  await command('/brand 竹林')
  await click('填入草稿')
  assert.equal(await idea.inputValue(),'竹林 · 留白')
  assert.equal(await page.getByTitle('选择模式').textContent(),'计划')
  assert.equal(calls.length,0)
})

test('file import validates locally, preserves overlong drafts, and allows disabling and uninstalling',async t=>{
  const {center,idea,click,installed,close,browse,calls,sources,command,page}=await setup(t)
  const draft='文'.repeat(3999)
  await idea.fill(draft)
  await browse()
  await click('导入插件')
  const upload=center.locator('input[type=file]')
  const chooser=page.waitForEvent('filechooser')
  await click('选择文件')
  await (await chooser).setFiles({name:'large.json',mimeType:'application/json',buffer:Buffer.alloc(32769)})
  await center.getByRole('alert').getByText(/32 KiB/).waitFor()
  await upload.setInputFiles({name:'brand.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(plugin))})
  await click('确认安装')
  await click('使用')
  await center.getByText(/4,000/).first().waitFor()
  assert.ok(await button(center,'填入草稿').isDisabled())
  assert.equal(await idea.inputValue(),draft)
  await click('返回插件中心')
  await click('停用')
  assert.ok(await button(center,'使用').isDisabled())
  await close()
  await command('/brand')
  await center.getByText(/已停用/).waitFor()
  await close()
  await browse()
  await click('启用')
  assert.ok(await button(center,'使用').isEnabled())
  await click('卸载')
  await click('取消')
  assert.equal(await installed.count(),1)
  await click('卸载')
  await click('确认卸载')
  assert.equal(await installed.count(),0)
  await close()
  await command('/brand')
  await center.getByText(/尚未安装/).waitFor()
  assert.equal(calls.length+sources.length,0)
})

test('a concurrent registration requires renewed approval and overlong command parameters stay editable',async t=>{
  const {page,center,command,click,editor,close,installed,calls}=await setup(t)
  await command('/install')
  await click('手写 JSON')
  await editor.fill(JSON.stringify(plugin))
  const competing={...plugin,version:'2.0.0',name:'另一份品牌名片'}
  await page.evaluate(item=>localStorage.setItem('atomsdev.workflow-plugins.v1',
    JSON.stringify([{plugin:item,enabled:true}])),competing)
  await click('确认安装')
  await center.getByRole('alert').getByText(/已变化/).waitFor()
  await center.getByText(/将替换.*另一份品牌名片/).waitFor()
  await click('确认更新')
  await installed.getByText(plugin.name,{exact:true}).waitFor()
  await close()
  await command('/brand '+'字'.repeat(501))
  const fill=button(center,'填入草稿')
  await center.getByRole('alert').getByText(/500/).waitFor()
  assert.ok(await fill.isDisabled())
  const input=center.getByLabel('品牌',{exact:true})
  await input.clear()
  assert.ok(await fill.isDisabled())
  await input.fill('小镇')
  assert.ok(await fill.isEnabled())
  assert.equal(calls.length,0)
})

test('remote links are opt-in, validate hosts, and never install on failed storage writes',async t=>{
  const {page,center,click,command,sources,close,browse,installed}=await setup(t)
  await command('/安装 https://untrusted.example/test.json')
  assert.equal(sources.length,0)
  await click('读取插件')
  await center.getByRole('alert').waitFor()
  await center.getByLabel('插件链接').fill(remote)
  await click('读取插件')
  await button(center,'确认安装').waitFor()
  assert.deepEqual(sources,[remote])
  await page.evaluate(()=>{Storage.prototype.setItem=()=>{throw new DOMException('Full','QuotaExceededError')}})
  await click('确认安装')
  await center.getByRole('alert').waitFor()
  await close()
  await browse()
  assert.equal(await installed.count(),0)
})

test('author command sends one scoped request, supports explicit retry and leaves plugin uninstalled on close',async t=>{
  const {center,click,command,idea,close,browse,installed,calls}=await setup(t,{author:(route,n)=>
    n===1?route.fulfill({status:429,json:{message:'当前额度已用尽'}}):done(route)})
  await command('/插件 制作品牌模板')
  await center.getByRole('alert').getByText(/额度/).waitFor()
  assert.deepEqual(calls,[{intent:'author-plugin',prompt:'制作品牌模板',providerId:provider.id,files:{}}])
  await center.getByLabel('插件需求').fill('仅生成品牌名片模板')
  await click('生成插件')
  await button(center,'确认安装').waitFor()
  assert.equal(calls.length,2)
  assert.equal(calls[1].prompt,'仅生成品牌名片模板')
  await close()
  assert.equal(await idea.inputValue(),'/插件 制作品牌模板')
  await browse()
  assert.equal(await installed.count(),0)
})

test('cancelling generation prevents stale results from replacing the author form',async t=>{
  const gate=Promise.withResolvers()
  const {page,center,click,browse,calls}=await setup(t,{author:async route=>{await gate.promise;return done(route)}})
  t.after(()=>gate.resolve())
  await browse()
  await click('对话创作')
  await center.getByLabel('插件需求').fill('为品牌设置统一风格')
  const started=page.waitForRequest(r=>r.method()==='POST' && r.url().endsWith('/api/generate'))
  await click('生成插件')
  await started
  const cancel=page.waitForRequest(r=>r.method()==='DELETE' && r.url().endsWith('/api/generate'))
  await click('取消生成')
  await cancel
  gate.resolve()
  assert.ok(await button(center,'生成插件').isEnabled())
  assert.equal(await button(center,'确认安装').count(),0)
  assert.equal(calls.length,1)
})
