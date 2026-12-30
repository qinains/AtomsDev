import {after, before, test} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'

const origin=process.env.BASE_URL||'http://127.0.0.1:17843'
const provider={id:'primary',model:'offline-goals',label:'离线模型',protocol:'chat'}
const checks=[
  {title:'显示保存按钮',steps:[{action:'visible',target:'保存'}]},
  {title:'界面符合品牌气质',steps:[]},
]
let browser
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})})
after(async()=>{await browser?.close()})

async function setup(t,width=1280) {
  const page=await browser.newPage({viewport:{width,height:720}})
  page.setDefaultTimeout(7500)
  const calls=[],errors=[]
  const planning=Promise.withResolvers(),building=Promise.withResolvers()
  page.on('pageerror',err=>errors.push(err.message))
  t.after(async()=>{
    planning.resolve()
    building.resolve()
    await page.close()
    assert.deepEqual(errors,[])
  })
  await page.route('**/api/config',route=>route.fulfill({json:{
    model:provider.model,defaultProvider:provider.id,providers:[provider],tools:[],
  }}))
  await page.route('**/api/generate',async route=>{
    const body=route.request().postDataJSON()
    calls.push(body)
    const result={state:null,files:{},reply:''}
    if(body.mode==='plan') result.proposal='保留这份计划'
    else if(body.mode==='goal' && !body.goal) {
      await planning.promise
      result.checks=checks
    } else {
      await building.promise
      result.files={'index.html':'<button>保存</button>'}
      result.reply='已生成按钮'
    }
    return route.fulfill({contentType:'application/x-ndjson',body:JSON.stringify({type:'done',result})+'\n'})
  })
  await page.goto(origin)
  await page.getByTitle(provider.model).waitFor()
  const mode=page.getByTitle('选择模式')
  const dialog=page.getByRole('dialog')
  const choose=async label=>{
    await mode.click()
    await dialog.getByText(label,{exact:true}).click()
  }
  return {page,calls,planning,building,mode,choose,dialog,idea:page.locator('#idea'),
    send:page.getByTitle('发送需求'),more:page.getByTitle('更多工具')}
}

test('mobile goal menu discloses quota and starts a single planning request from the original draft',async t=>{
  const {page,choose,dialog,more,idea,calls}=await setup(t,320)
  await choose('目标')
  const hint=page.locator('.goal-notice')
  assert.match(await hint.textContent(),/最多消耗 3 次生成额度/)
  assert.match(await hint.textContent(),/手动继续.*再次计入额度/)
  assert.match(await hint.textContent(),/修复一次/)
  assert.match(await hint.textContent(),/待确认/)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await choose('构建')
  await hint.waitFor({state:'detached'})
  const text='团队清单\n点击保存添加任务，保留配色'
  await idea.fill('/goal '+text)
  await more.click()
  await dialog.getByText('目标',{exact:true}).click()
  assert.equal(await dialog.getByLabel('应用目标',{exact:true}).inputValue(),text)
  assert.match(await dialog.innerText(),/最多消耗 3 次生成额度/)
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  const start=dialog.getByRole('button',{name:'开始',exact:true})
  assert.equal(calls.length,0)
  await Promise.all([page.waitForRequest('**/api/generate'),start.click()])
  await dialog.waitFor({state:'detached'})
  assert.equal(calls.length,1)
  assert.equal(calls[0].mode,'goal')
  assert.equal(calls[0].prompt,text)
  assert.equal(calls[0].goal,undefined)
})

test('offline or failed attachments block starting, and back and cancel discard only goal dialog edits',async t=>{
  const {page,idea,dialog,more,calls}=await setup(t,320)
  await idea.fill('原始目标')
  await page.locator('input[type=file]').setInputFiles({name:'invalid.bin',mimeType:'application/octet-stream',buffer:Buffer.from('bad')})
  await page.locator('.attachment-error').waitFor()
  await more.click()
  const open=dialog.getByText('目标',{exact:true})
  await open.click()
  const goal=dialog.getByLabel('应用目标',{exact:true})
  await goal.fill('本次编辑')
  await dialog.getByText(/附件未就绪/).waitFor()
  assert.ok(await dialog.getByRole('button',{name:'开始',exact:true}).isDisabled())
  await dialog.locator('.tools-back').click()
  await open.click()
  assert.equal(await goal.inputValue(),'原始目标')
  await goal.fill('取消本次编辑')
  await dialog.getByRole('button',{name:'取消',exact:true}).click()
  await dialog.waitFor({state:'detached'})
  assert.equal(await idea.inputValue(),'原始目标')
  await page.getByTitle('关闭附件提示').click()
  await more.click()
  await open.click()
  const start=dialog.getByRole('button',{name:'开始',exact:true})
  assert.ok(await start.isEnabled())
  await page.context().setOffline(true)
  await dialog.getByText(/离线/).waitFor()
  assert.ok(await start.isDisabled())
  assert.equal(calls.length,0)
})

test('goal mode accepts ordinary text and shows the actual planning, building and review stages',async t=>{
  const {page,idea,choose,mode,calls,send,planning,building}=await setup(t)
  await choose('目标')
  assert.match(await idea.getAttribute('placeholder'),/目标/)
  await idea.fill('做个保存按钮，符合品牌气质')
  await send.click()
  const report=page.locator('.goal-progress')
  await report.getByText('正在拆解验收项',{exact:true}).waitFor()
  assert.ok(await mode.isDisabled())
  planning.resolve()
  await report.getByText('正在构建应用',{exact:true}).waitFor()
  await report.getByText(checks[0].title,{exact:true}).waitFor()
  building.resolve()
  await page.locator('.checkpoint').waitFor()
  assert.equal(calls.length,2)
  assert.equal(calls[0].mode,'goal')
  assert.equal(calls[0].prompt,'做个保存按钮，符合品牌气质')
  assert.deepEqual(calls[1].goal.checks,checks)
  assert.deepEqual(await report.locator('.goal-outcome').allTextContents(),['通过','待确认'])
  await report.locator('summary').first().click()
  await report.getByText(/检查可见.*保存/).waitFor()
  await report.getByRole('button',{name:'确认符合'}).click()
  await report.getByText('人工确认',{exact:true}).waitFor()
  assert.doesNotMatch(await report.innerText(),/浏览器验收通过/)
  await page.reload()
  await report.getByText('人工确认',{exact:true}).waitFor()
  await report.getByRole('button',{name:'撤销确认'}).click()
  await report.getByText('待确认',{exact:true}).waitFor()
  assert.equal(calls.length,2)
  await idea.fill('修改按钮配色')
  await send.click()
  await page.locator('.checkpoint').nth(1).waitFor()
  assert.equal(await report.getByRole('button',{name:'确认符合'}).count(),0)
  await report.getByText('待确认',{exact:true}).waitFor()
})

test('a pending proposal cannot be silently replaced through either goal entry',async t=>{
  const {page,idea,choose,mode,calls,send,more,dialog}=await setup(t)
  await choose('计划')
  await idea.fill('保留现有需求')
  await send.click()
  const view=page.getByRole('button',{name:'查看计划'})
  await view.waitFor()
  for(const entry of [more,mode]) {
    await entry.click()
    const option=dialog.getByRole('button',{name:/^目标/})
    assert.ok(await option.isDisabled())
    await dialog.getByText(/先.*计划/).last().waitFor()
    await page.keyboard.press('Escape')
  }
  await view.click()
  assert.equal(await dialog.getByLabel('编辑计划').inputValue(),'保留这份计划')
  assert.equal(calls.length,1)
})

test('narrow historical report compares two rounds, keeps failed and manual checks distinct, wraps long actions',async t=>{
  const {page,calls}=await setup(t,320)
  // Use stored evidence to exercise the report independently of the live verifier.
  await page.evaluate(checks=>new Promise((resolve,reject)=>{
    const db=indexedDB.open('atomsdev.studio')
    db.onerror=()=>reject(db.error)
    db.onsuccess=()=>{
      const tx=db.result.transaction('projects','readwrite')
      const now=Date.now()
      const goal={
        phase:'incomplete',attempt:2,
        checks:[...checks,{title:'添加后刷新仍保留',steps:[
          {action:'fill',target:'任务',value:'item'.repeat(30)},
          {action:'click',target:'保存'},{action:'reload',target:''},{action:'absent',target:'暂无任务'},
        ]}],
        previous:[{status:'fail',detail:'初次没有按钮'},{status:'manual',detail:'需要人工检查'},{status:'fail',detail:'未能添加'}],
        findings:[{status:'pass',detail:'找到保存按钮'},{status:'manual',detail:'请对照品牌规范'},{status:'fail',detail:'刷新后任务丢失'}],
      }
      tx.objectStore('projects').put({id:'goal-report',name:'验收记录',currentId:'v1',updatedAt:now,versions:[
        {id:'v1',createdAt:now,events:[],reply:'已生成',prompt:'任务清单',files:{'index.html':'<button>保存</button>'},state:null,goal},
      ]})
      tx.oncomplete=()=>{db.result.close();resolve()}
      tx.onabort=()=>reject(tx.error)
    }
  }),checks)
  await page.goto(origin+'/#goal-report')
  await page.reload()
  await page.getByRole('button',{name:'对话',exact:true}).click()
  const report=page.locator('.goal-progress')
  await report.waitFor()
  assert.deepEqual(await report.locator('.goal-outcome').allTextContents(),['通过','待确认','未通过'])
  for(const item of await report.locator('summary').all()) await item.click()
  for(const text of ['初次没有按钮','找到保存按钮','请对照品牌规范','未能添加','刷新后任务丢失']) {
    await report.getByText(text,{exact:true}).waitFor()
  }
  assert.match(await report.innerText(),/输入.*item/)
  assert.match(await report.innerText(),/刷新页面/)
  assert.ok(await report.evaluate(el=>el.scrollWidth<=el.clientWidth))
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  const confirm=report.getByRole('button',{name:'确认符合'})
  assert.equal(await confirm.count(),1)
  await confirm.click()
  await report.getByText('人工确认',{exact:true}).waitFor()
  await report.getByText('仍有未通过项',{exact:true}).waitFor()
  assert.equal(calls.length,0)
})
