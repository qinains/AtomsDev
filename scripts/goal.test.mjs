import {test} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'

const prompt='制作只有一个加一按钮的计数器'
const checks=[{title:'点击加一后数值增加',steps:[
  {action:'visible',target:'0'},{action:'click',target:'加一'},{action:'visible',target:'1'},
]}]
const plan={checks,files:{},reply:'',state:null}
const counter=n=>({files:{'index.html':'<p id="count">0</p><button onclick="document.getElementById(&quot;count&quot;).textContent='+n+'">加一</button>'},state:{},reply:'候选应用'})
const done=result=>({body:JSON.stringify({type:'done',result})+'\n',contentType:'application/x-ndjson'})

async function start(t,handler) {
  const b=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
  t.after(()=>b.close())
  const page=await b.newPage()
  page.setDefaultTimeout(15000)
  const calls=[]
  await page.route('**/api/config',route=>route.fulfill({json:{model:'offline',tools:[]}}))
  await page.route('**/api/generate',async route=>{
    const req=route.request()
    const call={method:req.method(),id:req.headers()['x-run-id'],data:req.method()==='POST'?req.postDataJSON():null}
    calls.push(call)
    const result=await handler(call,calls.length)
    await route.fulfill(result).catch(()=>{})
  })
  await page.goto(process.env.BASE_URL||'http://127.0.0.1:17843')
  await page.getByTitle('选择模式').click()
  await page.getByRole('dialog').getByText('目标',{exact:true}).click()
  await page.locator('#idea').fill(prompt)
  await page.getByTitle('发送需求').click()
  await page.waitForURL(/#.+/)
  return {page,calls}
}

async function saved(page) {
  return page.evaluate(async()=>{
    const db=await new Promise(resolve=>{
      const req=indexedDB.open('atomsdev.studio',1)
      req.onsuccess=()=>resolve(req.result)
    })
    const record=await new Promise(resolve=>{
      const req=db.transaction('projects').objectStore('projects').get(location.hash.slice(1))
      req.onsuccess=()=>resolve(req.result)
    })
    db.close()
    return record
  })
}

test('real sandbox failure triggers exactly one repair with the frozen plan, then saves one verified version',async t=>{
  const {page,calls}=await start(t,(_,n)=>done(n===1?plan:counter(n===2?2:1)))
  await page.locator('.checkpoint').waitFor()
  assert.equal(calls.length,3)
  assert.equal(new Set(calls.map(c=>c.id)).size,3)
  assert.ok(calls.every(c=>c.method==='POST' && c.data.mode==='goal' && c.data.prompt===prompt))
  assert.equal(calls[0].data.goal,undefined)
  assert.deepEqual(calls[1].data.goal,{checks})
  assert.deepEqual(calls[2].data.goal.checks,checks)
  assert.equal(calls[2].data.goal.findings[0].status,'fail')
  assert.deepEqual(calls[2].data.files,counter(2).files)
  const record=await saved(page)
  assert.equal(record.versions.length,1)
  assert.equal(record.runId,undefined)
  assert.equal(record.goalJob,undefined)
  const report=record.versions[0].goal
  assert.equal(report.phase,'complete')
  assert.equal(report.previous[0].status,'fail')
  assert.equal(report.findings[0].status,'pass')
  await page.reload()
  await page.locator('.goal-progress').waitFor()
  const app=page.frameLocator('.stage iframe')
  await app.getByText('0',{exact:true}).waitFor()
  await app.getByText('加一').click()
  await app.getByText('1',{exact:true}).waitFor()
  assert.equal(calls.length,3)
})

test('ordinary edits recheck proven behavior, preserve a lost feature after reload and let the user retire it',async t=>{
  const {page,calls}=await start(t,(_,n)=>done(n===1?plan:{...counter(n===3?2:1),state:{
    turns:[{id:n-1,request:'修改',reply:'ok'}],keep:[],note:'',
    rules:[{key:'步长',value:n===2?'一':'二',pinned:true,turn:n-1}],
  }}))
  const input=page.locator('#idea')
  const watch=page.getByRole('group',{name:'持续验收设置'})
  await watch.getByText('后续自动复验 1 项').waitFor()
  await input.fill('改成蓝色')
  await input.press('Enter')
  // Reload after generation, while a real isolated click check is in progress.
  await page.locator('body > iframe').waitFor({state:'attached'})
  await page.reload()
  await page.getByText('历史验收 · 1 项未通过').waitFor()
  await page.getByText('交付检查：历史功能未通过').waitFor()
  await page.getByTitle('分享',{exact:true}).click()
  const publish=page.getByRole('button',{name:'创建分享链接'})
  assert.ok(await publish.isDisabled())
  await page.getByLabel('仍要分享此版本').check()
  assert.ok(await publish.isEnabled())
  await page.getByLabel('仍要分享此版本').uncheck()
  assert.ok(await publish.isDisabled())
  await page.keyboard.press('Escape')
  assert.equal(calls.length,3)
  let record=await saved(page)
  assert.equal(record.versions[1].regression.findings[0].status,'fail')
  assert.equal(record.versions[1].events.find(e=>e.type==='trace' && e.stage==='regression').outcome,'failed')
  assert.equal(record.versions[0].goal.phase,'complete')
  await input.fill('已有草稿')
  const repair=page.getByRole('button',{name:'填入修复建议'})
  assert.ok(await repair.isDisabled())
  await input.fill('')
  await repair.click()
  assert.match(await input.inputValue(),/加一/)
  assert.equal(calls.length,3)
  await input.press('Enter')
  await page.getByText('历史验收 · 1 项通过').waitFor()
  await page.getByText('交付检查：仅复验了历史功能，本次改动未单独验收').waitFor()
  await page.getByTitle('分享',{exact:true}).click()
  assert.ok(await publish.isEnabled())
  await page.keyboard.press('Escape')
  assert.equal(calls.length,4)
  await watch.locator('summary').click()
  await watch.getByRole('checkbox').click()
  await watch.getByText('后续自动复验 0 项').waitFor()
  assert.equal(await watch.getByRole('checkbox').isChecked(),false)
  await page.reload()
  await watch.getByText('后续自动复验 0 项').waitFor()
  await input.fill('去掉计数器')
  await input.press('Enter')
  await page.locator('.checkpoint').nth(3).waitFor()
  record=await saved(page)
  assert.equal(record.versions[3].regression,undefined)
  assert.equal(record.versions[2].regression.items[0].from,1)
  await page.locator('.checkpoint').first().getByText('恢复').click()
  await watch.getByText('后续自动复验 1 项').waitFor()
  await page.reload()
  await page.getByTitle('上下文',{exact:true}).click()
  await page.getByText('项目规则 · 1 / 12').click()
  await page.getByText('步长 · 手动固定 · #1').waitFor()
  assert.equal(await page.locator('.audit').getByText('一',{exact:true}).count(),1)
  assert.equal(calls.length,5)
})

test('stopping a local regression check keeps the new code but never reports a pass or resends a request',async t=>{
  const {page,calls}=await start(t,(_,n)=>done(n===1?plan:counter(n===2?1:2)))
  await page.locator('.checkpoint').waitFor()
  await page.locator('#idea').fill('修改标题')
  await page.locator('#idea').press('Enter')
  await page.locator('body > iframe').waitFor({state:'attached'})
  await page.getByTitle('停止生成').click()
  await page.getByText('历史验收 · 未完成').waitFor()
  await page.reload()
  await page.getByText('历史验收 · 未完成').waitFor()
  assert.equal(calls.length,3)
  const record=await saved(page)
  assert.deepEqual(record.versions[1].files,counter(2).files)
  assert.equal(record.versions[1].regression.findings,undefined)
})

test('refresh while building reconnects to the stage ID, not another plan or paid POST',async t=>{
  const gate=Promise.withResolvers()
  t.after(gate.resolve)
  const {page,calls}=await start(t,async(_,n)=>{
    if(n===2) await gate.promise
    return done(n===1?plan:counter(1))
  })
  await page.waitForFunction(()=>location.hash.length>1)
  await page.locator('.goal-check').first().waitFor()
  await waitForBuild(calls)
  await page.reload()
  await page.locator('.checkpoint').waitFor()
  gate.resolve()
  assert.deepEqual(calls.map(c=>c.method),['POST','POST','GET'])
  assert.equal(calls[1].id,calls[2].id)
  assert.equal((await saved(page)).versions[0].goal.phase,'complete')
})

test('refresh mid-check reuses its candidate and a second failure remains incomplete without more calls',async t=>{
  const {page,calls}=await start(t,(_,n)=>done(n===1?plan:counter(2)))
  await page.locator('body > iframe').waitFor({state:'attached'})
  const checkpoint=await saved(page)
  assert.equal(checkpoint.goalJob.progress.phase,'checking')
  assert.equal(checkpoint.runId,undefined)
  await page.reload()
  await page.locator('.checkpoint').waitFor()
  const record=await saved(page)
  assert.equal(record.versions.length,1)
  assert.equal(record.versions[0].goal.phase,'incomplete')
  assert.deepEqual(await page.locator('.goal-outcome').allTextContents(),['未通过'])
  assert.deepEqual(calls.map(c=>c.method),['POST','POST','POST'])
  assert.deepEqual(calls[2].data.goal.checks,checks)
  assert.equal(calls[2].data.goal.findings[0].status,'fail')
})

test('stop, reload and explicit resume at build keeps criteria and does not bill a second planner',async t=>{
  const gate=Promise.withResolvers()
  t.after(gate.resolve)
  const {page,calls}=await start(t,async(_,n)=>{
    if(n===2) await gate.promise
    return done(n===1?plan:counter(1))
  })
  await page.locator('.goal-check').first().waitFor()
  await waitForBuild(calls)
  const cancelled=page.waitForRequest(r=>r.method()==='DELETE')
  await page.getByTitle('停止生成').click()
  await cancelled
  await page.getByRole('button',{name:'继续目标'}).waitFor()
  gate.resolve()
  await page.reload()
  await page.getByRole('button',{name:'继续目标'}).waitFor()
  assert.deepEqual(calls.map(c=>c.method),['POST','POST','DELETE'])
  assert.equal(calls[2].id,calls[1].id)
  await page.getByRole('button',{name:'继续目标'}).click()
  await page.locator('.checkpoint').waitFor()
  assert.equal(calls.length,4)
  assert.deepEqual(calls[3].data.goal,{checks})
  assert.notEqual(calls[3].id,calls[1].id)
})

test('quota rejection pauses instead of looping; discard allows editing without a hidden retry',async t=>{
  const {page,calls}=await start(t,(_,n)=>n===1?done(plan):{status:429,json:{message:'当前额度不足'}})
  await page.getByRole('button',{name:'放弃目标'}).click()
  await page.getByTitle('发送需求').waitFor()
  assert.equal(await page.locator('#idea').inputValue(),prompt)
  assert.equal((await saved(page)).goalJob,undefined)
  assert.equal(calls.length,2)
  assert.equal(await page.locator('.checkpoint').count(),0)
})

async function waitForBuild(calls) {
  for(let n=0;n<100 && calls.length<2;n++) await new Promise(resolve=>setTimeout(resolve,25))
  assert.equal(calls.length,2)
}
