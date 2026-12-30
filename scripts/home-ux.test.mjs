import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'

const origin=new URL(process.env.BASE_URL||'http://127.0.0.1:17843').origin
assert.ok(['localhost','127.0.0.1','[::1]'].includes(new URL(origin).hostname))
let browser
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})})
after(async()=>{await browser?.close()})

const button=(element,name)=>element.getByRole('button',{name,exact:true})
async function setup(t,width=320) {
  const page=await browser.newPage({viewport:{width,height:720}})
  page.setDefaultTimeout(4500)
  const calls=[]
  await page.route('**/api/config',route=>route.fulfill({json:{model:'offline-home',tools:[]}}))
  await page.route('**/api/generate',route=>{
    calls.push(route.request().method())
    return route.fulfill({status:400,json:{message:'未授权发送'}})
  })
  t.after(async()=>{
    await page.close()
    assert.deepEqual(calls,[])
  })
  await page.goto(origin)
  await page.getByTitle('offline-home').waitFor()
  return {page,idea:page.locator('#idea'),demo:button(page,'体验自动验收'),mode:page.getByTitle('选择模式')}
}

test('one visible goal shortcut fills an editable, target-specific example without sending',async t=>{
  const {page,idea,demo,mode}=await setup(t)
  await demo.waitFor()
  assert.ok((await demo.boundingBox()).y<640)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await demo.click()
  await page.locator('#idea:focus').waitFor()
  assert.match(await idea.inputValue(),/计数器.*0.*点击.*\+1.*1.*刷新.*1/)
  assert.equal(await mode.textContent(),'目标')
  assert.equal(await demo.count(),0)
  await idea.clear()
  assert.equal(await demo.count(),0)
  await button(page,'填入示例：点击计数器').waitFor()
  await mode.click()
  await page.getByRole('dialog').getByText('构建',{exact:true}).click()
  await button(page,'手机应用').click()
  await demo.click()
  assert.match(await idea.inputValue(),/计数器.*点击.*清零.*0/)
  assert.doesNotMatch(await idea.inputValue(),/刷新/)
  assert.equal(await button(page,'手机应用').getAttribute('aria-pressed'),'true')
})

test('examples ask before changing user text and leave attachments and plugin commands alone',async t=>{
  const {page,idea,demo,mode}=await setup(t)
  const random=button(page,'随机试试')
  const dialog=page.getByRole('dialog')
  const sample=page.getByText('个人财务仪表盘',{exact:true})
  await random.click()
  const original=(await idea.inputValue())+'保留我写的说明'
  await idea.fill(original)
  assert.equal(await demo.count(),0)
  await random.click()
  assert.equal(await idea.inputValue(),original)
  await dialog.waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await idea.inputValue(),original)
  await sample.click()
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await button(dialog,'追加示例').click()
  assert.ok((await idea.inputValue()).startsWith(original+'\n\n'))
  assert.match(await idea.inputValue(),/Folio/)
  await idea.fill('长'.repeat(3990))
  await sample.click()
  assert.ok(await button(dialog,'追加示例').isDisabled())
  await button(dialog,'替换草稿').click()
  assert.match(await idea.inputValue(),/^制作.*Folio/)
  await idea.fill('/插件 新建我的工作流')
  assert.ok(await random.isDisabled())
  assert.ok(await page.locator('.idea-card').first().isDisabled())
  assert.equal(await demo.count(),0)
  await idea.clear()
  await page.locator('input[type=file]').setInputFiles({name:'rules.txt',mimeType:'text/plain',buffer:Buffer.from('说明')})
  await page.locator('.attachment-chip').waitFor()
  assert.equal(await demo.count(),0)
  assert.equal(await idea.inputValue(),'')
  assert.equal(await mode.textContent(),'构建')
  await page.getByTitle('移除附件').click()
  await demo.waitFor()
})

test('recent cards distinguish approvals, paused work and a checkpoint deadline without opening any project',async t=>{
  const {page}=await setup(t,1280)
  await page.clock.install()
  await page.evaluate(()=>new Promise((resolve,reject)=>{
    const request=indexedDB.open('atomsdev.studio')
    request.onerror=()=>reject(request.error)
    request.onsuccess=()=>{
      const tx=request.result.transaction('projects','readwrite')
      const now=Date.now()
      const progress={phase:'building',checks:[],attempt:1}
      const budget={id:'point',steps:4,events:[],expiresAt:now+60000}
      const goalJob={paused:true,progress,events:[]}
      const version=phase=>({currentId:'v',versions:[{id:'v',events:[],files:{'index.html':'<p>旧版本</p>'},goal:{...progress,phase}}]})
      for(const row of [
        {name:'计划',proposal:'步骤一'},
        {name:'模糊目标',goalJob:{...goalJob,suggestion:'新建议'}},
        {name:'目标中断',goalJob},
        {name:'等待继续',budget,goalJob},
        {name:'无效记录',budget:{...budget,invalid:true}},
        {name:'验收',...version('review')},
        {name:'修复',...version('incomplete')},
        {name:'断线',budget,runId:'active'},
      ]) tx.objectStore('projects').put({id:row.name,updatedAt:now,currentId:'',versions:[],pending:'原需求',...row})
      tx.oncomplete=()=>{request.result.close();resolve()}
      tx.onabort=()=>reject(tx.error)
    }
  }))
  await page.reload()
  await button(page,'查看全部').click()
  const card=name=>page.locator('.project-card').filter({has:page.getByText(name,{exact:true})})
  for(const [name,state] of [['计划','待确认计划'],['模糊目标','待确认目标'],['目标中断','目标已暂停'],
    ['等待继续','断点可续'],['无效记录','断点已失效'],['验收','待人工确认'],['修复','验收未完成'],['断线','待接回任务']]) {
    await card(name).getByText(state).waitFor()
  }
  await page.clock.fastForward(65000)
  await card('等待继续').getByText('断点已过期').waitFor()
  await page.setViewportSize({width:320,height:680})
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
})
