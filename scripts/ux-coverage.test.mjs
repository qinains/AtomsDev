import {after, before, test} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'

const origin=new URL(process.env.BASE_URL||'http://127.0.0.1:17843').origin
assert.ok(['localhost','127.0.0.1','[::1]'].includes(new URL(origin).hostname))
let browser
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})})
after(async()=>{await browser?.close()})

const files=n=>({
  'index.html':'<title>工作台</title><h1>修改 '+n+'</h1><button>记录</button>',
  'styles.css':'h1 { margin: '+n+'px; }',
  'app.js':'document.querySelector("button").onclick=()=>localStorage.setItem("saved","yes")',
})
const button=(root,name)=>root.getByRole('button',{name,exact:true})
const focused=locator=>locator.evaluate(el=>el===document.activeElement)
const fits=locator=>locator.evaluate(el=>el.scrollWidth<=el.clientWidth)

async function setup(t,width=1280) {
  const page=await browser.newPage({viewport:{width,height:760},serviceWorkers:'block'})
  page.setDefaultTimeout(6000)
  const errors=[],calls=[]
  page.on('pageerror',err=>errors.push(err.message))
  t.after(async()=>{
    await page.close()
    assert.deepEqual(errors,[])
  })
  await page.route('**/api/config',route=>route.fulfill({json:{model:'ux-test',tools:[]}}))
  await page.route('**/api/generate',route=>{
    const body=route.request().postDataJSON()
    calls.push(body)
    if(body.prompt==='服务忙') return route.fulfill({status:429,json:{message:'当前额度不足'}})
    const packets=[
      {type:'status',text:'写入代码 · 10'},
      {type:'status',text:'写入代码 · 20'},
      {type:'done',result:{files:files(calls.length),reply:'已更新',state:{
        note:'',turns:calls.map(({prompt},i)=>({id:i+1,request:prompt,reply:'完成'})),keep:[calls.length],
      }}},
    ]
    return route.fulfill({contentType:'application/x-ndjson',body:packets.map(v=>JSON.stringify(v)).join('\n')+'\n'})
  })
  // Keep the host clipboard untouched and exercise both permission outcomes.
  await page.addInitScript(()=>{
    if(window!==window.top) return
    Object.defineProperty(navigator,'clipboard',{value:{
      async writeText(text) {
        if(!this.allowed) throw new DOMException('Denied','NotAllowedError')
        this.last=text
      },
    }})
  })
  await page.goto(origin)
  await page.getByTitle('ux-test').waitFor()
  const idea=page.locator('#idea')
  const dialog=page.getByRole('dialog')
  async function send(text) {
    const n=calls.length+1
    await idea.fill(text)
    await idea.press('Enter')
    await page.frameLocator('.stage iframe').getByText('修改 '+n,{exact:true}).waitFor()
  }
  return {page,calls,idea,dialog,send}
}

test('home shortcuts respect open dialogs; dismissing with backdrop and Escape restores keyboard focus',async t=>{
  const {page,idea,dialog,calls}=await setup(t)
  const help=page.getByTitle('使用帮助')
  await help.click()
  await dialog.getByText('按目标自动验收').waitFor()
  await page.keyboard.press('Control+k')
  assert.equal(await dialog.getAttribute('aria-label'),'使用 AtomsDev')
  await page.mouse.click(5,5)
  await dialog.waitFor({state:'detached'})
  assert.ok(await focused(help))
  await button(page,'随机试试').click()
  const first=await idea.inputValue()
  assert.ok(first && await focused(idea))
  await button(page,'随机试试').click()
  const draft=await idea.inputValue()
  assert.ok(draft && draft!==first)
  await page.keyboard.press('Meta+k')
  await dialog.getByText('还没有项目。').waitFor()
  assert.ok(await focused(dialog.getByLabel('搜索项目')))
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'detached'})
  assert.ok(await focused(idea))
  await page.getByTitle('查找项目').click()
  await button(dialog,'新建项目').click()
  await dialog.waitFor({state:'detached'})
  await page.locator('#idea:focus').waitFor()
  assert.equal(await idea.inputValue(),draft)
  assert.equal(calls.length,0)
})

test('a goal example is available only in the empty home composer and never submits or replaces user text',async t=>{
  const {page,idea,dialog,calls,send}=await setup(t,320)
  const example=button(page,'填入示例：点击计数器')
  const choose=async mode=>{
    await page.getByTitle('选择模式').click()
    await dialog.getByText(mode,{exact:true}).click()
  }
  assert.equal(await example.count(),0)
  await idea.fill('原有内容')
  await choose('目标')
  assert.equal(await example.count(),0)
  assert.equal(await idea.inputValue(),'原有内容')
  await idea.clear()
  await example.click()
  await page.locator('#idea:focus').waitFor()
  assert.match(await idea.inputValue(),/计数器.*0.*点击.*\+1.*1.*刷新.*1/)
  assert.equal(await example.count(),0)
  assert.equal(calls.length,0)
  assert.ok(await fits(page.locator('html')))
  await idea.clear()
  await button(page,'手机应用').click()
  await example.click()
  assert.match(await idea.inputValue(),/点击.*清零.*0/)
  assert.doesNotMatch(await idea.inputValue(),/刷新/)
  await button(page,'网页').click()
  await choose('构建')
  await send('非首页计数器')
  await button(page,'对话').click()
  await choose('目标')
  assert.equal(await idea.inputValue(),'')
  assert.equal(await example.count(),0)
  assert.equal(calls.length,1)
})

test('large project shelf expands, supports keyboard rename and search, and cancels deletion without losing a draft',async t=>{
  const {page,dialog,send,idea,calls}=await setup(t)
  for(let n=1;n<=7;n++) {
    await send('清单 '+n)
    await page.getByTitle('返回首页').click()
  }
  const cards=page.locator('.project-card')
  const oldest=cards.filter({hasText:'清单 1'})
  await cards.nth(5).waitFor()
  assert.equal(await cards.count(),6)
  assert.equal(await oldest.count(),0)
  await button(page,'查看全部').click()
  await oldest.getByTitle('重命名项目').click()
  const name=dialog.getByLabel('项目名称')
  await name.fill('   ')
  assert.ok(await button(dialog,'保存').isDisabled())
  await name.fill('   旧清单   ')
  await name.press('Enter')
  await cards.filter({hasText:'旧清单'}).first().waitFor()
  await button(page,'收起').click()
  await button(page,'灵感示例').click()
  await button(page,'随机试试').click()
  const draft=await idea.inputValue()
  await button(page,'最近项目').click()
  await cards.first().getByTitle('删除项目').click()
  await button(dialog,'取消').click()
  assert.equal(await cards.count(),6)
  await page.keyboard.press('Control+k')
  const search=dialog.getByLabel('搜索项目')
  await search.fill('没有此项')
  await search.press('Enter')
  await dialog.getByText('没有找到匹配的项目。').waitFor()
  await search.fill('旧清单')
  await search.press('Enter')
  await page.locator('.project-title').getByText('旧清单',{exact:true}).waitFor()
  await page.getByTitle('历史版本').click()
  await page.goBack()
  await dialog.waitFor({state:'detached'})
  assert.equal(await idea.inputValue(),draft)
  assert.equal(calls.length,7)
})

test('mobile IME and drag cancellation preserve the draft; an empty failed project can be inspected and resubmitted',async t=>{
  const {page,idea,dialog,calls,send}=await setup(t,320)
  await idea.fill('第一行')
  await idea.evaluate(el=>{
    const text=new DataTransfer()
    text.setData('text/plain','不是附件')
    el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,clipboardData:text}))
    for(const type of ['dragover','drop']) el.dispatchEvent(new DragEvent(type,{bubbles:true,dataTransfer:text}))
  })
  assert.equal(await page.locator('.drop-layer').count(),0)
  await idea.press('Shift+Enter')
  await idea.pressSequentially('abc')
  await idea.dispatchEvent('keydown',{key:'Enter',isComposing:true})
  assert.equal(await idea.inputValue(),'第一行\nabc')
  const dataTransfer=await page.evaluateHandle(()=>{
    const data=new DataTransfer()
    data.items.add(new File(['文本'],'notes.txt',{type:'text/plain'}))
    return data
  })
  await idea.dispatchEvent('dragover',{dataTransfer})
  const drop=page.getByText('松开以添加附件')
  await drop.waitFor()
  await idea.evaluate(el=>el.dispatchEvent(new DragEvent('dragleave',{bubbles:true,relatedTarget:el.form.querySelector('button')})))
  assert.ok(await drop.isVisible())
  await idea.dispatchEvent('dragleave',{dataTransfer})
  await drop.waitFor({state:'detached'})
  await dataTransfer.dispose()
  assert.equal(await page.locator('.attachment-chip').count(),0)
  assert.equal(calls.length,0)
  await idea.fill('服务忙')
  await idea.press('Enter')
  await page.getByRole('alert').getByText('当前额度不足').waitFor()
  await page.getByTitle('关闭提示').click()
  assert.equal(await idea.inputValue(),'服务忙')
  await page.getByTitle('选择模式').click()
  await dialog.getByText('计划',{exact:true}).click()
  await page.getByText('描述需求，先拟定一份可修改的计划。').waitFor()
  await page.getByTitle('选择模式').click()
  await dialog.getByText('构建',{exact:true}).click()
  assert.ok(await page.getByTitle('分享',{exact:true}).isDisabled())
  assert.ok(await page.getByTitle('下载源码').isDisabled())
  await page.getByTitle('历史版本').click()
  await dialog.getByText(/首次构建成功/).waitFor()
  await dialog.getByTitle('关闭',{exact:true}).click()
  await page.getByTitle('上下文详情').click()
  await dialog.getByText('暂无模型用量报告。').waitFor()
  await page.keyboard.press('Escape')
  await button(page,'应用').click()
  await button(page,'代码').click()
  await page.getByText('等待生成源码').waitFor()
  await button(page,'预览').click()
  await button(page,'对话').click()
  await send('制作表单')
  assert.deepEqual(calls.map(c=>c.prompt),['服务忙','制作表单'])
  assert.ok(await fits(page.locator('html')))
})

test('attachment budget rejects the new batch only; reviewing a plan discloses re-sending and requires the original request',async t=>{
  const {page,idea,dialog}=await setup(t,320)
  let requests=0
  await page.route('**/api/generate',route=>{
    requests++
    const body=route.request().postDataJSON()
    assert.equal(body.mode,'plan')
    assert.deepEqual(body.attachments.map(item=>item.name),['first.txt'])
    const result={files:{},reply:'',state:null,proposal:'先整理资料，再构建看板'}
    return route.fulfill({body:JSON.stringify({type:'done',result})+'\n'})
  })
  await page.locator('.compose-controls').evaluate(el=>el.scrollIntoView({block:'start'}))
  const tools=page.getByTitle('更多工具')
  await tools.click()
  assert.ok((await dialog.boundingBox()).y>(await tools.boundingBox()).y)
  await page.mouse.click(4,4)
  await dialog.waitFor({state:'detached'})
  await tools.click()
  await dialog.getByText('使用模板创建').click()
  await dialog.getByText('任务看板',{exact:true}).click()
  assert.match(await idea.inputValue(),/^参考模板/)
  const file=page.locator('input[type=file]')
  const doc=name=>({name,mimeType:'text/plain',buffer:Buffer.from('x'.repeat(9000))})
  await file.setInputFiles(doc('first.txt'))
  await page.getByText('first.txt',{exact:true}).waitFor()
  await file.setInputFiles([doc('second.txt'),doc('third.txt')])
  await page.getByText(/合计不能超过 24,000/).waitFor()
  assert.equal(await page.locator('.attachment-chip').count(),1)
  assert.ok(await page.getByTitle('发送需求').isDisabled())
  await page.getByTitle('关闭附件提示').click()
  await page.getByTitle('选择模式').click()
  await dialog.getByText('计划',{exact:true}).click()
  await idea.press('Enter')
  await button(page,'查看计划').waitFor()
  await idea.press('Enter')
  await dialog.getByText(/将再次发送 1 份附件/).waitFor()
  await page.keyboard.press('Escape')
  await idea.clear()
  await button(page,'查看计划').click()
  await dialog.getByText('请先填写构建需求。').waitFor()
  assert.ok(await button(dialog,'按计划构建').isDisabled())
  assert.equal(requests,1)
})

test('a running revision blocks competing actions but keeps history and archived context inspectable',async t=>{
  const {page,idea,dialog,send}=await setup(t)
  await send('初始要求')
  await send('已确认的修改')
  const hold=Promise.withResolvers()
  t.after(()=>hold.resolve())
  await page.route('**/api/generate',async route=>{
    await hold.promise
    return route.fulfill({body:JSON.stringify({type:'done',result:{files:files(3),reply:'完成',state:null}})+'\n'})
  })
  await page.evaluate(()=>{Storage.prototype.setItem=()=>{throw new DOMException('Full','QuotaExceededError')}})
  await button(page.frameLocator('.stage iframe'),'记录').click()
  const repair=button(page,'AI 修复')
  await repair.waitFor()
  assert.ok(await repair.isEnabled())
  await idea.fill('调整样式')
  await idea.press('Enter')
  await page.getByTitle('停止生成').waitFor()
  assert.ok(await repair.isDisabled())
  await page.getByTitle('关闭报错').click()
  await idea.evaluate(el=>{
    const dataTransfer=new DataTransfer()
    dataTransfer.items.add(new File(['资料'],'extra.txt',{type:'text/plain'}))
    for(const type of ['dragover','drop']) el.dispatchEvent(new DragEvent(type,{bubbles:true,dataTransfer}))
  })
  assert.equal(await page.locator('.attachment-chip,.drop-layer').count(),0)
  await page.getByTitle('历史版本').click()
  assert.ok(await button(dialog,'恢复').isDisabled())
  await page.keyboard.press('Escape')
  await page.getByTitle('上下文详情').click()
  await dialog.getByText(/本次构建 · Token 用量/).waitFor()
  await dialog.locator('.memory-note summary').click()
  await dialog.getByText('#1 · 折叠',{exact:true}).waitFor()
  await dialog.getByText('#2 · 保留',{exact:true}).waitFor()
  const extensions=dialog.locator('.extensions summary')
  await extensions.click()
  await dialog.getByText('暂无工具注册信息。').waitFor()
  await extensions.click()
  await page.keyboard.press('Escape')
  hold.resolve()
  await page.locator('.checkpoint').nth(2).waitFor()
})

test('a pending proposal locks both restore controls until explicitly resolved, including after reload',async t=>{
  const {page,send,idea,dialog}=await setup(t)
  await send('第一个版本')
  await send('第二个版本')
  const proposal='保留第二版，在此基础上增加筛选'
  let requests=0
  await page.route('**/api/generate',route=>{
    requests++
    assert.equal(route.request().postDataJSON().mode,'plan')
    return route.fulfill({body:JSON.stringify({type:'done',result:{files:{},reply:'',state:null,proposal}})+'\n'})
  })
  await page.getByTitle('选择模式').click()
  await dialog.getByText('计划',{exact:true}).click()
  await page.locator('input[type=file]').setInputFiles({name:'plan.txt',mimeType:'text/plain',buffer:Buffer.from('筛选')})
  const attachment=page.locator('.attachment-chip')
  await attachment.waitFor()
  await idea.fill('增加筛选')
  await idea.press('Enter')
  const view=button(page,'查看计划')
  await view.waitFor()
  const restore=button(page.locator('.transcript'),'恢复')
  assert.ok(await restore.isDisabled())
  await page.locator('.chat-pane').getByText(/先.*计划.*恢复/).waitFor()
  await page.getByTitle('历史版本').click()
  assert.ok(await button(dialog,'恢复').isDisabled())
  await dialog.getByText(/先.*计划.*恢复/).waitFor()
  await page.reload()
  await attachment.waitFor()
  assert.ok(await restore.isDisabled())
  assert.equal(await idea.inputValue(),'增加筛选')
  await view.click()
  assert.equal(await dialog.getByLabel('编辑计划').inputValue(),proposal)
  await button(dialog,'放弃计划').click()
  await restore.click()
  await page.locator('.checkpoint').nth(2).waitFor()
  await page.frameLocator('.stage iframe').getByText('修改 1',{exact:true}).waitFor()
  assert.equal(requests,1)
})

test('long chats page backwards with absolute version numbers; all versions stay restorable outside the mounted window',async t=>{
  const {page,dialog,send,calls}=await setup(t,390)
  await send('长会话')
  // Populate a realistic archive without running forty extra generation requests.
  await page.evaluate(()=>new Promise((resolve,reject)=>{
    const open=indexedDB.open('atomsdev.studio')
    open.onerror=()=>reject(open.error)
    open.onsuccess=()=>{
      const tx=open.result.transaction('projects','readwrite')
      const store=tx.objectStore('projects')
      const read=store.get(location.hash.slice(1))
      read.onsuccess=()=>{
        const row=read.result
        const base=row.versions[0]
        row.versions=Array.from({length:43},(_,i)=>({
          ...base,id:'v'+(i+1),prompt:'第 '+(i+1)+' 条需求',createdAt:base.createdAt+i,
          files:{'index.html':'<h1>快照 '+(i+1)+'</h1>'},
          events:[{type:'status',text:'写入快照 '+(i+1)}],
          state:{...base.state,note:'记忆 '+(i+1)},
        }))
        store.put({...row,currentId:'v43',updatedAt:base.createdAt+43})
      }
      tx.oncomplete=()=>{open.result.close();resolve()}
      tx.onabort=()=>reject(tx.error)
    }
  }))
  await page.reload()
  await button(page,'对话').click()
  const more=button(page,'加载更早记录')
  const turns=page.locator('.turn')
  const transcript=page.locator('.transcript')
  await more.waitFor()
  assert.equal(await turns.count(),20)
  assert.equal(await turns.first().locator('.checkpoint span').first().innerText(),'V24')
  assert.equal(await turns.last().locator('.checkpoint span').first().innerText(),'V43')
  assert.equal(await transcript.locator('.step-label').count(),0)
  await transcript.evaluate(el=>{el.scrollTop=0})
  const previous=transcript.getByText('第 24 条需求',{exact:true})
  const y=(await previous.boundingBox()).y
  await more.click()
  await transcript.getByText('第 4 条需求',{exact:true}).waitFor()
  assert.equal(await turns.count(),40)
  assert.ok(Math.abs((await previous.boundingBox()).y-y)<3,'加载早期记录不应跳离原阅读位置')
  await more.click()
  assert.equal(await turns.count(),43)
  assert.equal(await more.count(),0)
  await turns.first().locator('.steps summary').click()
  await turns.first().getByText('写入快照 1',{exact:true}).waitFor()
  await page.getByTitle('返回首页').click()
  await page.locator('.project-card .idea-card').click()
  await button(page,'对话').click()
  assert.equal(await turns.count(),20)
  await page.getByTitle('历史版本').click()
  assert.equal(await dialog.locator('.version-item').count(),43)
  const oldest=dialog.locator('.version-item').filter({has:page.getByText('V1',{exact:true})})
  await button(oldest,'恢复').click()
  await page.frameLocator('.stage iframe').getByText('快照 1',{exact:true}).waitFor()
  await button(page,'对话').click()
  assert.equal(await turns.count(),20)
  await turns.last().getByText('V44',{exact:true}).waitFor()
  await page.getByTitle('上下文详情').click()
  await dialog.getByText('记忆 1',{exact:true}).waitFor()
  await dialog.getByText(/最多可检索 64 轮/).waitFor()
  await page.keyboard.press('Escape')
  await send('恢复后修改')
  assert.equal(calls[1].state.note,'记忆 1')
  assert.equal(calls[1].files['index.html'],'<h1>快照 1</h1>')
})

test('restore from chat, copy the selected source, escape full screen and recover from blocked downloads',async t=>{
  const {page,send,calls}=await setup(t)
  await send('建立页面')
  await send('修改颜色')
  const first=page.locator('.turn').first()
  await first.locator('.steps summary').click()
  await first.locator('.step-label').waitFor()
  assert.deepEqual(await first.locator('.step-label').allTextContents(),['写入代码 · 20'])
  await button(first,'恢复').click()
  await page.locator('.checkpoint').nth(2).waitFor()
  await page.getByTitle('全屏',{exact:true}).click()
  await button(page,'代码').click()
  await button(page,'styles.css').click()
  await page.getByTitle('复制源码').click()
  await button(page,'请手动复制').waitFor()
  await page.evaluate(()=>{navigator.clipboard.allowed=true})
  await button(page,'请手动复制').click()
  await button(page,'已复制').waitFor()
  assert.equal(await page.evaluate(()=>navigator.clipboard.last),files(1)['styles.css'])
  await page.keyboard.press('Escape')
  await page.getByTitle('全屏',{exact:true}).waitFor()
  await button(page,'预览').click()
  await page.frameLocator('.stage iframe').getByText('修改 1').waitFor()
  await page.evaluate(()=>{URL.createObjectURL=()=>{throw Error('下载被阻止')}})
  const warning=page.waitForEvent('dialog')
  const download=page.getByTitle('下载源码')
  const click=download.click()
  const alert=await warning
  const message=alert.message()
  await alert.accept()
  await click
  assert.match(message,/下载失败/)
  // The alert closes before React commits the reset of the busy state.
  await download.click({trial:true})
  assert.ok(await download.isEnabled())
  assert.equal(calls.length,2)
})

test('mobile sharing recovers from publish and revoke errors, with clipboard fallback and independent version links',async t=>{
  const {page,dialog,send}=await setup(t,320)
  let published=0,revoked=0
  await page.route(/\/api\/shares(?:\/[\w-]+)?$/,route=>{
    const request=route.request()
    if(request.method()==='POST') {
      if(++published===1) return route.fulfill({status:503,json:{message:'暂时无法发布'}})
      const version=published-1
      assert.deepEqual(request.postDataJSON().files,files(version))
      return route.fulfill({json:{id:String(version).repeat(24),owner:'test-owner',expiresAt:Date.now()+86400000}})
    }
    assert.equal(request.method(),'DELETE')
    assert.equal(request.url(),origin+'/api/shares/'+'1'.repeat(24))
    if(++revoked===1) return route.fulfill({status:503,json:{message:'撤销失败，请重试'}})
    return route.fulfill({json:{}})
  })
  await send('第一个版本')
  const share=page.getByTitle('分享',{exact:true})
  const create=button(dialog,'创建分享链接')
  await share.click()
  await create.click()
  await dialog.getByRole('alert').getByText('暂时无法发布').waitFor()
  await create.click()
  const first=dialog.getByLabel('V1 分享链接')
  const url=await first.inputValue()
  await button(dialog,'复制链接').click()
  await dialog.getByText('链接已选中，请手动复制。').waitFor()
  assert.ok(await focused(first))
  assert.ok(await first.evaluate(el=>el.selectionStart===0 && el.selectionEnd===el.value.length))
  await page.evaluate(()=>{navigator.clipboard.allowed=true})
  await button(dialog,'复制链接').click()
  await button(dialog,'已复制').waitFor()
  assert.equal(await page.evaluate(()=>navigator.clipboard.last),url)
  await page.keyboard.press('Escape')
  await button(page,'对话').click()
  await send('第二个版本')
  await share.click()
  await dialog.getByText('已分享的历史版本').waitFor()
  await create.click()
  const second=dialog.getByLabel('V2 分享链接')
  const newest=await second.inputValue()
  assert.notEqual(newest,url)
  await first.click()
  assert.equal(await first.inputValue(),url)
  const history=dialog.locator('.published').filter({has:page.getByLabel('V1 分享链接')})
  const revoke=button(history,'撤销链接')
  const confirm=button(history,'确认撤销')
  await revoke.click()
  await button(history,'取消').click()
  assert.equal(revoked,0)
  await revoke.click()
  assert.ok(await fits(dialog))
  await confirm.click()
  await dialog.getByText('撤销失败，请重试').waitFor()
  assert.equal(await first.inputValue(),url)
  await confirm.click()
  await dialog.getByText('V1 的分享链接已撤销。').waitFor()
  assert.equal(await first.count(),0)
  assert.equal(await second.inputValue(),newest)
  assert.equal(await dialog.getByRole('alert').count(),0)
  assert.equal(revoked,2)
})

test('mobile app help shows only compatible extensions, independent of the web configuration',async t=>{
  const {page,dialog}=await setup(t,360)
  await page.route('**/api/config',route=>route.fulfill({json:{model:'mobile-config',tools:[
    {name:'web_only',plugin:true,label:'编辑网页结构'},
    {name:'native_edit',plugin:true,label:'更新手机应用',tsx:['expo']},
    {name:'inspect',plugin:false,label:'查看项目'},
  ]}}))
  await page.reload()
  await page.getByTitle('mobile-config').waitFor()
  await button(page,'手机应用').click()
  await button(page,'手机应用').click()
  await page.getByTitle('使用帮助').click()
  await dialog.locator('.extensions summary').click()
  await dialog.getByText('native_edit').waitFor()
  assert.equal(await dialog.getByText('web_only').count(),0)
  assert.equal(await dialog.getByRole('listitem').count(),2)
  await dialog.locator('.extensions summary').click()
  await page.keyboard.press('Escape')
  await button(page,'网页').click()
  await page.getByTitle('使用帮助').click()
  await dialog.locator('.extensions summary').click()
  await dialog.getByText('web_only').waitFor()
})

test('guest copy cannot be repeated during a slow storage request and is re-enabled on failure',async t=>{
  const {page}=await setup(t)
  const id='r'.repeat(24)
  await page.route('**/api/shares/'+id,route=>route.fulfill({json:{
    name:'只读表单',files:files(1),expiresAt:Date.now()+86400000,
  }}))
  await page.goto(origin+'/s/'+id)
  const copy=button(page,'创建副本')
  await copy.waitFor()
  // Hold the asynchronous storage request until the disabled state can be observed.
  await page.evaluate(()=>{
    indexedDB.open=()=>{
      const request={error:new DOMException('空间不足','QuotaExceededError')}
      window.rejectCopy=()=>request.onerror()
      return request
    }
  })
  await copy.click()
  assert.ok(await copy.isDisabled())
  await page.evaluate(()=>window.rejectCopy())
  await page.getByRole('alert').getByText('空间不足').waitFor()
  await page.getByTitle('关闭提示').click()
  assert.ok(await copy.isEnabled())
  assert.equal(await page.getByRole('alert').count(),0)
  await page.frameLocator('iframe').getByText('修改 1').waitFor()
})

test('a guest can dismiss storage errors, keep using a snapshot, and navigate home after a failed copy or load',async t=>{
  const {page,calls}=await setup(t,360)
  const id='u'.repeat(24)
  const path='/s/'+id
  const name='只读应用'+'Z'.repeat(70)
  const ready=Promise.withResolvers()
  let loads=0
  await page.route('**/api/shares/'+id,async route=>{
    if(++loads>1) return route.fulfill({status:404,json:{message:'此快照已过期'}})
    await ready.promise
    return route.fulfill({json:{name,files:files(1),expiresAt:Date.now()+86400000}})
  })
  await page.goto(origin+path)
  await page.getByText('正在载入应用…').waitFor()
  ready.resolve()
  const preview=page.frameLocator('iframe')
  await preview.getByText('修改 1').waitFor()
  assert.ok(await fits(page.locator('header')))
  await page.evaluate(()=>{
    const set=Storage.prototype.setItem
    Storage.prototype.setItem=function(key,value) {
      if(key.startsWith('atomsdev:preview:')) throw new DOMException('Full','QuotaExceededError')
      return set.call(this,key,value)
    }
    indexedDB.open=()=>{throw Error('浏览器无法创建副本')}
  })
  const close=page.getByTitle('关闭提示')
  const copy=button(page,'创建副本')
  await button(preview,'记录').click()
  await page.getByRole('alert').getByText(/本次预览数据无法保存/).waitFor()
  await close.click()
  await copy.click()
  await page.getByRole('alert').getByText('浏览器无法创建副本').waitFor()
  await close.click()
  assert.ok(await copy.isEnabled())
  await preview.getByText('修改 1').waitFor()
  await page.getByTitle('前往 AtomsDev').click()
  await page.locator('#idea').waitFor()
  await page.goto(origin+path)
  await page.getByText('此快照已过期').waitFor()
  await button(page.locator('main'),'前往 AtomsDev').click()
  await page.locator('#idea').waitFor()
  assert.equal(calls.length,0)
})
