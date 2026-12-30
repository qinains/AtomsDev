import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'

const origin=new URL(process.env.BASE_URL||'http://127.0.0.1:17843').origin
assert.ok(['localhost','127.0.0.1','[::1]'].includes(new URL(origin).hostname))
const button=(root,name)=>root.getByRole('button',{name,exact:true})
const files={'index.html':'<p>已交付的页面</p>'}
const version={id:'v1',createdAt:1700000000000,prompt:'制作页面',reply:'完成',events:[],files}
const shareId='s'.repeat(24)
const snapshot={name:'公开作品',files,expiresAt:Date.now()+86400000}
const manifest={schema:1,name:'布局',version:'1.0.0',command:'layout',mode:'build',
  description:'只调整布局',fields:[],template:'将页面改为双栏布局'}
let browser
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})})
after(async()=>{await browser?.close()})

async function setup(t) {
  const page=await browser.newPage({serviceWorkers:'block'})
  page.setDefaultTimeout(5500)
  const calls=[],errors=[]
  page.on('pageerror',err=>errors.push(err.message))
  t.after(async()=>{
    await page.close()
    assert.deepEqual(errors,[])
    assert.deepEqual(calls,[])
  })
  await page.route('**/api/config',r=>r.fulfill({json:{model:'edge-model'}}))
  await page.route('**/api/generate',r=>{
    calls.push(r.request().method())
    return r.fulfill({status:400,json:{message:'未授权发送'}})
  })
  return {page,idea:page.locator('#idea'),dialog:page.getByRole('dialog')}
}

async function home(page,rows=[]) {
  await page.goto(origin)
  await page.getByTitle('edge-model').waitFor()
  if(!rows.length) return
  await page.evaluate(rows=>new Promise((resolve,reject)=>{
    const request=indexedDB.open('atomsdev.studio')
    request.onerror=()=>reject(request.error)
    request.onsuccess=()=>{
      const tx=request.result.transaction('projects','readwrite')
      for(const row of rows) tx.objectStore('projects').put(row)
      tx.oncomplete=()=>{request.result.close();resolve()}
      tx.onabort=()=>reject(tx.error)
    }
  }),rows.map((row,i)=>({id:'project-'+i,updatedAt:Date.now(),currentId:'v1',versions:[version],...row})))
  await page.reload()
  await page.locator('.project-card').first().waitFor()
}

test('a project can re-enable a failed historical check; imported records remain readable',async t=>{
  const {page,dialog,idea}=await setup(t)
  await page.addInitScript(()=>Object.defineProperty(navigator,'platform',{value:'Linux x86_64'}))
  const check={title:'可填写姓名',steps:[{action:'fill',target:'姓名'}]}
  const items=[{from:1,check}]
  const failed={...version,watch:[],regression:{items,findings:[{status:'fail',detail:'未找到姓名输入框'}]},
    events:[{type:'status',text:'写入完成'},{type:'legacy',text:'旧版未知事件'}]}
  await home(page,[
    {name:'未保存的检查',pendingReview:{...version,regression:{items}}},
    {name:'检查被打断',versions:[{...version,regression:{items}}]},
    {name:'导入旧项目',target:'legacy',versions:[failed]},
  ])
  await page.getByText('Ctrl K',{exact:true}).waitFor()
  await page.getByText('待复验',{exact:true}).waitFor()
  await page.getByText('验收未完成',{exact:true}).waitFor()
  await page.getByText('历史功能未通过',{exact:true}).click()
  await page.getByText('在「姓名」输入「」',{exact:true}).waitFor()
  await page.locator('.steps summary').click()
  await page.getByText('写入完成').waitFor()
  assert.equal(await page.getByText('旧版未知事件').count(),0)
  await page.getByText('后续自动复验 0 项').click()
  const watch=page.getByRole('checkbox',{name:/可填写姓名/})
  await watch.click()
  await page.getByText('后续自动复验 1 项').waitFor()
  await page.reload()
  await page.getByText('后续自动复验 1 项').click()
  assert.ok(await watch.isChecked())
  await page.getByTitle('上下文',{exact:true}).click()
  await dialog.locator('.extensions summary').click()
  await dialog.getByText('暂无工具注册信息。').waitFor()
  await dialog.locator('.extensions summary').click()
  await dialog.getByText('暂无工具注册信息。').waitFor({state:'hidden'})
  await page.goBack()
  await dialog.waitFor({state:'detached'})
  await button(page,'灵感示例').click()
  await idea.fill('不覆盖我的草稿')
  await button(page,'随机试试').click()
  await button(dialog,'取消').click()
  assert.equal(await idea.inputValue(),'不覆盖我的草稿')
})

test('offline pauses disclose prior token usage without cache data and never resume on their own',async t=>{
  const {page,dialog}=await setup(t)
  await page.addInitScript(()=>Object.defineProperty(navigator,'platform',{value:'MacIntel'}))
  const progress={phase:'building',checks:[],attempt:1}
  const goalJob={paused:true,progress,events:[]}
  const budget={id:'hold',steps:3,expiresAt:Date.now()+60000,events:[
    {type:'usage',input:120,output:4},{type:'context',action:'整理历史',detail:'按需保留上下文'},
  ]}
  await home(page,[
    {name:'预算任务',budget,pending:'原稿'},
    {name:'目标中断',goalJob,pending:'未完成'},
    {name:'目标建议',goalJob:{...goalJob,suggestion:'建议清单'},pending:'做个应用'},
  ])
  await page.getByText('⌘ K',{exact:true}).waitFor()
  await page.context().setOffline(true)
  const open=name=>page.locator('.project-card').getByText(name,{exact:true}).click()
  await open('预算任务')
  assert.ok(await button(page,'从断点继续').isDisabled())
  await page.locator('.budget-paused').getByText(/已离线/).waitFor()
  await page.getByTitle('上下文',{exact:true}).click()
  await dialog.getByText('本次构建 · 整理历史').waitFor()
  assert.match(await dialog.locator('.context-report > dl').innerText(),/120/)
  assert.equal(await dialog.getByText('其中命中缓存').count(),0)
  await page.keyboard.press('Escape')
  await page.getByTitle('历史版本').click()
  await dialog.getByText(/先从断点继续或放弃断点/).waitFor()
  await page.keyboard.press('Escape')
  await page.getByTitle('返回首页').click()
  await open('目标中断')
  await page.locator('.goal-paused').getByText(/已离线/).waitFor()
  assert.ok(await button(page,'继续目标').isDisabled())
  await page.getByTitle('返回首页').click()
  await open('目标建议')
  await page.getByText(/联网后可确认/).waitFor()
  assert.ok(await button(page,'确认并构建').isDisabled())
  await page.context().setOffline(false)
  await button(page,'确认并构建').click({trial:true})
})

test('attachment errors stay with their originating project, and blocked goal forms cannot submit',async t=>{
  const {page,dialog,idea}=await setup(t)
  await home(page,[{name:'其他应用'}])
  const file=page.locator('input[type=file]')
  await file.evaluate(input=>{
    Object.defineProperty(input,'files',{value:null,configurable:true})
    input.dispatchEvent(new Event('change',{bubbles:true}))
    delete input.files
  })
  assert.equal(await page.locator('.attachment-chip').count(),0)
  await file.setInputFiles({name:'spec.md',mimeType:'text/markdown',buffer:Buffer.from('示例')})
  await page.locator('.attachment-chip').waitFor()
  await idea.fill('/插件 设计页面')
  await page.getByText(/请先移除附件/).waitFor()
  assert.ok(await page.getByTitle('发送需求').isDisabled())
  await idea.fill('  ')
  await page.getByTitle('更多工具').click()
  await dialog.getByText('目标',{exact:true}).click()
  await dialog.getByText(/将向所选模型发送 1 份附件/).waitFor()
  assert.ok(await button(dialog,'开始').isDisabled())
  await dialog.locator('form').evaluate(form=>form.requestSubmit())
  assert.ok(await dialog.isVisible())
  await page.keyboard.press('Escape')
  await page.getByTitle('移除附件').click()
  await page.evaluate(()=>{
    File.prototype.arrayBuffer=function(){
      if(this.name==='slow.png') return new Promise((_,reject)=>{window.rejectRead=reject})
      return Promise.reject('device disconnected')
    }
  })
  const image={name:'lost.png',mimeType:'image/png',buffer:Buffer.from('sample')}
  await file.setInputFiles(image)
  await page.getByText('附件解析失败，请重新选择。').waitFor()
  await file.setInputFiles({...image,name:'slow.png'})
  await page.waitForFunction(()=>!!window.rejectRead)
  await page.getByText('其他应用',{exact:true}).click()
  await page.locator('.checkpoint').waitFor()
  await page.evaluate(()=>window.rejectRead(Error('old project')))
  assert.equal(await page.locator('.attachment-error').count(),0)
})

test('plugin JSON errors and empty defaults are actionable; a no-input command ignores extra arguments',async t=>{
  const {page,idea,dialog}=await setup(t)
  await home(page)
  await page.context().setOffline(true)
  await idea.fill('/插件 自动拟定')
  assert.ok(await page.getByTitle('发送需求').isDisabled())
  await idea.fill('/plugin')
  await idea.press('Enter')
  const click=name=>button(dialog,name).click()
  await click('导入插件')
  const file=dialog.locator('input[type=file]')
  await file.setInputFiles([])
  assert.equal(await dialog.getByRole('alert').count(),0)
  await click('手写 JSON')
  const json=dialog.getByLabel('插件 JSON',{exact:true})
  await json.fill('{}')
  await dialog.getByRole('alert').waitFor()
  assert.ok(await button(dialog,'确认安装').isDisabled())
  await json.fill(JSON.stringify({...manifest,template:'风格：{{theme}}',fields:[{key:'theme',label:'主题',initial:''}]}))
  await dialog.getByText(/主题：待填写/).waitFor()
  await json.fill(JSON.stringify(manifest))
  await click('确认安装')
  await page.clock.install()
  await page.evaluate(()=>{
    const release=URL.revokeObjectURL
    URL.revokeObjectURL=url=>{release(url);window.released=url}
  })
  const [download]=await Promise.all([page.waitForEvent('download'),click('导出 JSON')])
  assert.equal(download.suggestedFilename(),'layout.json')
  await page.clock.fastForward(1100)
  assert.equal(await page.evaluate(()=>window.released),download.url())
  await page.keyboard.press('Escape')
  await idea.fill('/layout 忽略这段文字')
  await idea.press('Enter')
  await dialog.getByText(/此插件不接受参数/).waitFor()
  await click('填入草稿')
  await page.clock.runFor(32)
  await page.locator('#idea:focus').waitFor()
  assert.equal(await idea.inputValue(),manifest.template)
})

test('cancelled plugin file reads cannot replace a newer review; repeated author clicks spend one request',async t=>{
  const {page,dialog,idea}=await setup(t)
  await home(page)
  await idea.fill('/plugin')
  await idea.press('Enter')
  const click=name=>button(dialog,name).click()
  await click('导入插件')
  await page.evaluate(()=>{
    File.prototype.text=function(){
      if(this.name==='stale.json') return new Promise(resolve=>{window.finishRead=resolve})
      return Promise.reject('unavailable')
    }
  })
  const file=dialog.locator('input[type=file]')
  const json={name:'stale.json',mimeType:'application/json',buffer:Buffer.from('{}')}
  await file.setInputFiles(json)
  await click('取消读取')
  await file.setInputFiles({...json,name:'lost.json'})
  await dialog.getByText('操作未完成，请重试。').waitFor()
  await click('手写 JSON')
  await page.evaluate(()=>window.finishRead('{}'))
  await dialog.getByText('页面润色',{exact:true}).waitFor()
  await click('返回插件中心')
  await click('对话创作')
  const requests=[]
  await page.route('**/api/generate',route=>{
    requests.push(route.request().postDataJSON())
    return route.fulfill({body:JSON.stringify({type:'done',result:{files:{},reply:'',state:null,plugin:manifest}})+'\n'})
  })
  await dialog.getByLabel('插件需求').fill('整理布局')
  await button(dialog,'生成插件').evaluate(el=>{el.click();el.click()})
  await dialog.getByText('布局',{exact:true}).waitFor()
  assert.deepEqual(requests,[{intent:'author-plugin',prompt:'整理布局',files:{}}])
})

test('a malformed protected share is revoked; clipboard fallback selects the code without changing the link',async t=>{
  const {page,dialog}=await setup(t)
  await home(page,[{name:'作品'}])
  await page.getByText('作品',{exact:true}).click()
  await page.evaluate(()=>{
    const fetch=window.fetch
    let first=true
    window.fetch=(url,options)=>{
      if(first && options?.method==='POST' && url==='/api/shares') {
        first=false
        return Promise.reject('failed')
      }
      return fetch(url,options)
    }
    Object.defineProperty(window,'localStorage',{get(){throw new DOMException('storage denied')}})
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{
      if(!window.clipboardAllowed) throw new DOMException('permission denied')
      window.copied=text
    }}})
  })
  const code='C'.repeat(22)
  const owner='local-owner'
  const calls=[]
  await page.route(/\/api\/shares(?:\/[^/]+)?$/,r=>{
    const req=r.request()
    calls.push([req.method(),req.headers().authorization])
    if(req.method()==='DELETE') return r.fulfill({json:{ok:true}})
    return r.fulfill({json:{id:shareId,owner,expiresAt:snapshot.expiresAt,code:calls.length===1?'short':code}})
  })
  await page.getByTitle('分享',{exact:true}).click()
  const hidden=dialog.getByRole('checkbox',{name:'隐藏顶部栏'})
  assert.ok(!await hidden.isChecked())
  await hidden.check()
  await dialog.getByRole('checkbox',{name:'需要访问码'}).check()
  const create=button(dialog,'创建分享链接')
  await create.click()
  await dialog.getByText('操作未完成，请重试。').waitFor()
  await create.click()
  await dialog.getByText(/未获得有效访问码/).waitFor()
  assert.equal(await dialog.locator('.published').count(),0)
  assert.deepEqual(calls,[['POST',undefined],['DELETE','Bearer '+owner]])
  await create.click()
  const access=dialog.getByLabel('V1 访问码',{exact:true})
  const copy=button(dialog,'复制访问码')
  await copy.click()
  await dialog.getByText('访问码已选中，请手动复制。').waitFor()
  assert.equal(await access.getAttribute('type'),'text')
  assert.equal(await access.evaluate(node=>node.value.slice(node.selectionStart,node.selectionEnd)),code)
  await page.evaluate(()=>{window.clipboardAllowed=true})
  await page.clock.install()
  await copy.click()
  await button(dialog,'已复制').waitFor()
  await page.clock.fastForward(2300)
  await copy.waitFor()
  assert.equal(await page.evaluate(()=>window.copied),code)
  assert.equal(await dialog.getByLabel('V1 分享链接').inputValue(),origin+'/s/'+shareId+'?hideHeader=1')
})

test('snapshot load and storage errors stay recoverable without exposing a partial app',async t=>{
  const {page}=await setup(t)
  const replies=[{status:429,body:'too many visits'},null,{status:401,json:{}},{json:snapshot}]
  await page.route('**/api/shares/'+shareId,r=>{
    const response=replies.shift()
    return response?r.fulfill(response):r.abort()
  })
  await page.goto(origin+'/s/'+shareId)
  await page.getByText(/访问过于频繁/).waitFor()
  assert.equal(await page.locator('iframe').count(),0)
  await page.reload()
  await page.getByText('无法加载应用，请刷新后重试。').waitFor()
  assert.equal(await page.locator('iframe').count(),0)
  await page.reload()
  const input=page.getByLabel('访问码')
  await input.fill('   ')
  await input.evaluate(node=>node.form.requestSubmit())
  assert.ok(await button(page,'打开应用').isDisabled())
  assert.equal(replies.length,1)
  await input.fill('c'.repeat(22))
  await input.press('Enter')
  await page.frameLocator('iframe').getByText('已交付的页面').waitFor()
  await page.evaluate(()=>{indexedDB.open=()=>{throw 'quota'}})
  await button(page,'创建副本').click()
  await page.getByText('复制失败，请稍后重试。').waitFor()
  assert.ok(await button(page,'创建副本').isEnabled())
})
