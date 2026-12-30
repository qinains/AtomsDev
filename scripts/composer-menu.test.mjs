import {selectTarget} from './select-target.mjs'
import {after, before, test} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'

const origin=process.env.BASE_URL||'http://127.0.0.1:17843'
const provider={id:'primary',label:'主模型',model:'test-flash',protocol:'chat',vision:true}
let browser
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})})
after(async()=>{await browser?.close()})

async function setup(t,width=1280) {
  const page=await browser.newPage({viewport:{width,height:720}})
  page.setDefaultTimeout(4500)
  const release=Promise.withResolvers()
  const errors=[]
  const calls=[]
  page.on('pageerror',err=>errors.push(err.message))
  t.after(async()=>{
    release.resolve()
    await page.close()
    assert.deepEqual(errors,[])
  })
  await page.route('**/api/config',route=>route.fulfill({json:{
    model:provider.model,defaultProvider:provider.id,providers:[provider],tools:[],
  }}))
  await page.route('**/api/generate',async route=>{
    calls.push(route.request().postDataJSON())
    await release.promise
    const result={files:{'index.html':'<h1>成功</h1>'},reply:'生成完成',state:{}}
    await route.fulfill({body:JSON.stringify({type:'done',result})+'\n'})
  })
  await page.goto(origin)
  await page.getByTitle(provider.model).waitFor()
  const more=page.getByTitle('更多工具')
  const mode=page.getByTitle('选择模式')
  const dialog=page.getByRole('dialog')
  const prompt=page.locator('#idea')
  return {page,more,mode,dialog,prompt,calls,release}
}

test('composer plugins append templates and theme constraints without replacing the draft',async t=>{
  const {more,dialog,prompt,calls}=await setup(t)
  const draft='保留已有需求'
  await prompt.fill(draft)
  await more.click()
  await dialog.getByText('使用模板创建',{exact:true}).click()
  await dialog.getByText('任务看板',{exact:true}).click()
  const template=await prompt.inputValue()
  assert.ok(template.startsWith(draft))
  assert.match(template,/任务看板/)
  await more.click()
  await dialog.getByText('主题',{exact:true}).click()
  // Select all immediately after applying the theme, before the next paint.
  // A deferred caret reset must not erase the user's new selection.
  const selection=await dialog.getByText('极简',{exact:true}).evaluate(async option=>{
    option.click()
    await Promise.resolve()
    const input=document.querySelector('#idea')
    input.focus()
    input.select()
    await new Promise(resolve=>requestAnimationFrame(resolve))
    return [input.selectionStart,input.selectionEnd]
  })
  const styled=await prompt.inputValue()
  assert.ok(styled.startsWith(template))
  assert.match(styled,/极简/)
  assert.deepEqual(selection,[0,styled.length])
  assert.equal(calls.length,0)
  await prompt.fill('字'.repeat(3999))
  await more.click()
  await dialog.getByText('主题',{exact:true}).click()
  await dialog.getByText('复古',{exact:true}).click()
  await dialog.getByRole('alert').waitFor()
  assert.equal((await prompt.inputValue()).length,3999)
})

test('mobile goal dialog edits a single copy of the draft; Escape cancels without sending or switching modes',async t=>{
  const {page,more,mode,dialog,prompt,calls}=await setup(t,320)
  const draft='保留浅色风格\n跟踪团队任务'
  await prompt.fill(draft)
  await more.click()
  await dialog.getByText('目标',{exact:true}).click()
  const goal=dialog.locator('textarea[aria-label="应用目标"]')
  const start=dialog.getByRole('button',{name:'开始',exact:true})
  assert.equal(await dialog.getByRole('textbox').count(),1)
  assert.equal(await goal.inputValue(),draft)
  assert.equal(await dialog.getByLabel('验收标准').count(),0)
  assert.equal(await dialog.getByText('加入需求',{exact:true}).count(),0)
  await goal.fill('  ')
  assert.ok(await start.isDisabled())
  await goal.fill('/goal')
  assert.ok(await start.isDisabled())
  await goal.fill('/安装 /plugins/launch.json')
  assert.ok(await start.isDisabled())
  await dialog.getByText(/插件命令/).waitFor()
  await goal.fill('管理每日任务\n按负责人筛选')
  assert.ok(await start.isEnabled())
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  assert.equal(await mode.textContent(),'构建')
  assert.equal(await prompt.inputValue(),draft)
  assert.equal(calls.length,0)
})

test('bare /goal switches mode locally; the command hint is distinct from plugin commands',async t=>{
  const {page,mode,prompt,calls}=await setup(t)
  const notice=page.locator('.goal-notice')
  await prompt.fill('/goal')
  await notice.waitFor()
  assert.match(await notice.innerText(),/\/goal .+/)
  assert.equal(await page.locator('.plugin-command-hint').count(),0)
  await prompt.press('Enter')
  assert.equal(await mode.textContent(),'目标')
  assert.equal(await prompt.inputValue(),'')
  assert.match(await prompt.getAttribute('placeholder'),/目标/)
  await prompt.fill('/goal 做个任务看板')
  assert.match(await notice.innerText(),/验收/)
  assert.equal(await page.locator('.plugin-command-hint').count(),0)
  assert.equal(calls.length,0)
})

test('attachments menu opens a real file picker; mode switch preserves input and locks during generation',async t=>{
  const {page,more,mode,dialog,prompt,calls,release}=await setup(t)
  const targets=page.getByRole('group',{name:'创建类型'})
  assert.equal(await targets.getByText('网页',{exact:true}).getAttribute('aria-pressed'),'true')
  await selectTarget(page,'web')
  assert.equal(await targets.getByText('网页',{exact:true}).getAttribute('aria-pressed'),'true')
  await page.locator('.composer').getByText('展示网站',{exact:true}).waitFor()
  await prompt.fill('保留内容')
  await more.click()
  const chooser=page.waitForEvent('filechooser')
  await dialog.getByText('附件',{exact:true}).click()
  await (await chooser).setFiles({name:'test.txt',mimeType:'text/plain',buffer:Buffer.from('参考文本')})
  await page.locator('.attachment-chip').waitFor()
  await mode.click()
  await dialog.getByText('计划',{exact:true}).click()
  assert.equal(await mode.textContent(),'计划')
  assert.match(await prompt.getAttribute('placeholder'),/计划/)
  assert.equal(await prompt.inputValue(),'保留内容')
  assert.equal(calls.length,0)
  await mode.click()
  await dialog.getByText('构建',{exact:true}).click()
  await page.getByTitle('发送需求').click()
  await page.getByTitle('停止生成').waitFor()
  assert.ok(await mode.isDisabled())
  assert.ok(await more.isDisabled())
  release.resolve()
  await page.locator('.checkpoint').waitFor()
  assert.equal(calls.length,1)
  assert.equal(calls[0].target,'web')
  assert.equal(await targets.count(),0)
  assert.equal(calls[0].attachments[0].text,'参考文本')
  await more.click()
  await dialog.getByText('主题',{exact:true}).waitFor()
})

test('mobile menus anchor to controls within the viewport, close on Escape and restore focus',async t=>{
  const {page,more,mode,dialog}=await setup(t,320)
  const model=page.getByRole('button',{name:'选择模型'})
  for(const trigger of [more,mode,model]) {
    await trigger.click()
    await dialog.waitFor()
    if(trigger===model) {
      await dialog.getByText('推荐',{exact:true}).waitFor()
      await dialog.getByText(/可识图/).waitFor()
      await dialog.getByText(/Chat Completions/).waitFor()
    }
    const a=await trigger.boundingBox()
    const box=await dialog.boundingBox()
    assert.ok(box.x>=0 && box.x+box.width<=320 && box.y>=0 && box.y+box.height<=720)
    assert.ok(Math.min(Math.abs(box.y+box.height-a.y), Math.abs(box.y-a.y-a.height))<16)
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
    assert.ok(await trigger.evaluate(el=>el===document.activeElement))
  }
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
})
