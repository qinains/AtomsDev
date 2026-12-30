import {chromium} from 'playwright'
import {test} from 'node:test'
import assert from 'node:assert/strict'

const base = process.env.BASE_URL || 'http://127.0.0.1:17843'
const secret = 'private user prompt'
const appFiles = version=>({
  'index.html':'<title>Counter</title><b>'+version+'</b><button>Increase</button><output></output>',
  'app.js':`let count = Number(localStorage.getItem('value')||0);
    const out = document.querySelector("output");out.textContent=count;
    document.querySelector("button").onclick = () => {
      localStorage.setItem("value",++count);out.textContent=count
    }`
})

async function setup(t) {
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
  t.after(()=>browser.close())
  const owner=await (await browser.newContext()).newPage()
  const guest=await browser.newPage()
  owner.setDefaultTimeout(7500)
  guest.setDefaultTimeout(7500)
  let calls=0
  await owner.route('**/api/generate',route=>route.fulfill({
    contentType:'application/x-ndjson',
    body:JSON.stringify({type:'done',result:{files:appFiles('version'+(++calls)),reply:'Private',state:{note:secret}}})+'\n'
  }))
  const turn=async()=>{
    const expected=calls+1
    await owner.locator('#idea').fill(secret)
    await owner.getByTitle('发送需求').click()
    await owner.frameLocator('.stage iframe').getByText('version'+expected).waitFor()
  }
  await owner.goto(base)
  await turn()
  const publish=async({hideHeader=false,requireCode=false}={})=>{
    await owner.getByTitle('分享',{exact:true}).click()
    if(hideHeader) await owner.getByRole('checkbox',{name:'隐藏顶部栏'}).check()
    const protection=owner.getByRole('checkbox',{name:'需要访问码'})
    assert.ok(!await protection.isChecked())
    if(requireCode) await protection.check()
    const request = owner.waitForRequest(req=>req.url().endsWith('/api/shares')&&req.method()==='POST')
    await owner.getByText('创建分享链接').click()
    const data=(await request).postDataJSON()
    assert.equal(data.name,'Counter')
    assert.deepEqual(Object.keys(data).sort(),requireCode?['files','name','requireCode']:['files','name'])
    if(requireCode) assert.equal(data.requireCode,true)
    assert.ok(!JSON.stringify(data).includes(secret))
    const field=owner.locator('dialog .published input').first()
    await field.waitFor()
    const url=await field.inputValue()
    assert.ok(url.startsWith(base+'/s/'))
    await owner.keyboard.press('Escape')
    return url
  }
  return {owner,guest,publish,turn}
}

test('published snapshot stays pinned, isolates data, can be remixed and revoked after reload',async t=>{
  const {owner,guest,publish,turn}=await setup(t)
  const frame=owner.frameLocator('.stage iframe')
  await frame.getByText('Increase').click()
  await frame.getByText('1',{exact:true}).waitFor()
  const url=await publish()
  assert.equal(new URL(url).search,'')
  await turn()
  await owner.reload()
  const res=await guest.goto(url)
  assert.ok(res.ok())
  const shared=guest.frameLocator('iframe')
  await shared.getByText('version1').waitFor()
  await shared.getByText('0',{exact:true}).waitFor()
  await shared.getByText('Increase').click()
  await shared.getByText('1',{exact:true}).waitFor()
  assert.ok(!(await guest.locator('body').innerText()).includes(secret))
  await guest.getByText('创建副本').click()
  await guest.frameLocator('.stage iframe').getByText('0',{exact:true}).waitFor()
  assert.ok(!guest.url().includes('/s/'))
  await owner.getByTitle('分享',{exact:true}).click()
  await owner.getByText('撤销链接',{exact:true}).click()
  await owner.getByText('确认撤销').click()
  await owner.locator('.published input').waitFor({state:'detached'})
  await guest.goto(url)
  await guest.getByText('无法打开分享链接').waitFor()
})

test('headerless sharing fills the viewport, persists on reopen, and switches copy and open links without republishing',async t=>{
  const {owner,guest,publish,turn}=await setup(t)
  let published=0
  owner.on('request',req=>{
    if(req.url().endsWith('/api/shares') && req.method()==='POST') published++
  })
  const url=await publish({hideHeader:true})
  const plain=url.split('?')[0]
  assert.equal(url,plain+'?hideHeader=1')
  await guest.goto(url)
  const frame=guest.frameLocator('iframe')
  await frame.getByText('version1').waitFor()
  assert.equal(await guest.locator('header').count(),0)
  assert.equal(await guest.getByText('创建副本').count(),0)
  for(const viewport of [{width:1280,height:720},{width:320,height:640}]) {
    await guest.setViewportSize(viewport)
    assert.deepEqual(await guest.locator('iframe').boundingBox(),{x:0,y:0,...viewport})
  }
  await frame.getByText('Increase').click()
  await frame.getByText('1',{exact:true}).waitFor()

  await owner.reload()
  await owner.setViewportSize({width:320,height:700})
  const share=owner.getByTitle('分享',{exact:true})
  await share.click()
  const panel=owner.getByRole('dialog')
  const hidden=panel.getByRole('checkbox',{name:'隐藏顶部栏'})
  const field=panel.getByLabel('V1 分享链接')
  const open=panel.getByRole('link',{name:'打开'})
  assert.ok(await hidden.isChecked())
  assert.equal(await field.inputValue(),url)
  assert.equal(await open.getAttribute('href'),url)
  assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await owner.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{
    writeText(text){ this.last=text },
  }}))
  const copy=panel.getByRole('button',{name:'复制链接'})
  await copy.click()
  await panel.getByRole('button',{name:'已复制'}).waitFor()
  assert.equal(await owner.evaluate(()=>navigator.clipboard.last),url)
  await hidden.uncheck()
  assert.equal(await field.inputValue(),plain)
  assert.equal(await open.getAttribute('href'),plain)
  await copy.click()
  assert.equal(await owner.evaluate(()=>navigator.clipboard.last),plain)
  await guest.goto(plain)
  await guest.getByText('创建副本').waitFor()
  await owner.keyboard.press('Escape')
  await owner.setViewportSize({width:1280,height:720})
  await turn()
  await share.click()
  assert.ok(!await hidden.isChecked())
  await hidden.check()
  assert.equal(await field.inputValue(),url)
  assert.equal(published,1)
  await panel.getByText('撤销链接',{exact:true}).click()
  await panel.getByText('确认撤销').click()
  await field.waitFor({state:'detached'})
  await guest.goto(url)
  await guest.getByText('无法打开分享链接').waitFor()
})

test('a private link keeps the access code separate and a guest must unlock each visit, including headerless visits',async t=>{
  const {owner,guest,publish}=await setup(t)
  const url=await publish({hideHeader:true,requireCode:true})
  const endpoint=base+'/api/shares/'+new URL(url).pathname.split('/').pop()
  await owner.reload()
  await owner.setViewportSize({width:320,height:740})
  await owner.getByTitle('分享',{exact:true}).click()
  const dialog=owner.getByRole('dialog')
  const control=dialog.getByRole('checkbox',{name:'需要访问码'})
  assert.ok(await control.isChecked() && await control.isDisabled())
  await dialog.getByText(/撤销.*重新创建/).waitFor()
  await dialog.getByText(/隐藏顶部栏.*不等于保密/).last().waitFor()
  const field=dialog.getByLabel('V1 访问码',{exact:true})
  const code=await field.inputValue()
  assert.match(code,/^[\w-]{22}$/)
  assert.equal(await field.getAttribute('type'),'password')
  await dialog.getByTitle('查看访问码').click()
  assert.equal(await field.getAttribute('type'),'text')
  await dialog.getByTitle('隐藏访问码').click()
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth))
  assert.equal(new URL(url).search,'?hideHeader=1')
  assert.equal(await dialog.getByRole('link',{name:'打开'}).getAttribute('href'),url)
  await owner.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{
    writeText(text){ this.last=text },
  }}))
  await dialog.getByRole('button',{name:'复制访问码'}).click()
  assert.equal(await owner.evaluate(()=>navigator.clipboard.last),code)
  await dialog.getByRole('button',{name:'复制链接'}).click()
  assert.equal(await owner.evaluate(()=>navigator.clipboard.last),url)

  const requests=[]
  guest.on('request',req=>{
    if(req.url().startsWith(endpoint)) requests.push([req.method(),req.url(),req.headers().authorization])
  })
  await guest.setViewportSize({width:320,height:640})
  await guest.goto(url)
  const input=guest.getByLabel('访问码',{exact:true})
  const unlock=guest.getByRole('button',{name:'打开应用'})
  await input.waitFor()
  assert.deepEqual(requests,[['GET',endpoint,undefined]])
  assert.equal(await guest.locator('iframe,header').count(),0)
  assert.ok(!await guest.getByText('Counter').count())
  assert.ok(await unlock.isDisabled())
  for(const invalid of ['访问码'.repeat(7)+'错',url,'short']) {
    await input.fill(invalid)
    await unlock.click()
    await guest.getByRole('alert').filter({hasText:/22 位/}).waitFor()
    assert.equal(requests.length,1)
    assert.ok(await input.isEditable())
  }
  const wrong=code[0]==='x'?'y'+code.slice(1):'x'+code.slice(1)
  await input.fill(wrong)
  await unlock.click()
  await guest.getByRole('alert').filter({hasText:/访问码不正确/}).waitFor()
  assert.equal(await guest.locator('iframe').count(),0)
  await guest.route(endpoint,route=>route.fulfill({status:429,json:{}}),{times:1})
  await input.fill(code)
  await unlock.click()
  await guest.getByText(/过于频繁/).waitFor()
  assert.equal(await guest.locator('iframe').count(),0)
  await input.fill(code)
  await input.press('Enter')
  await guest.frameLocator('iframe').getByText('version1').waitFor()
  assert.equal(guest.url(),url)
  assert.deepEqual(requests.slice(1),[wrong,code,code].map(value=>['GET',endpoint,'Bearer '+value]))
  assert.equal(await guest.locator('header').count(),0)
  assert.deepEqual(await guest.locator('iframe').boundingBox(),{x:0,y:0,width:320,height:640})
  assert.ok(!await guest.evaluate(value=>JSON.stringify([localStorage,sessionStorage]).includes(value),code))
  await guest.reload()
  await input.waitFor()
  assert.equal(await input.inputValue(),'')
  assert.equal(await guest.locator('iframe').count(),0)
  assert.deepEqual(requests.at(-1),['GET',endpoint,undefined])

  await dialog.getByText('撤销链接',{exact:true}).click()
  await dialog.getByText('确认撤销').click()
  await field.waitFor({state:'detached'})
  assert.ok(await control.isEnabled())
  await input.fill(code)
  await unlock.click()
  await guest.getByText('无法打开分享链接').waitFor()
  assert.equal(await guest.locator('iframe').count(),0)
})

test('deleting project withdraws its published snapshot',async t=>{
  const {owner,guest,publish}=await setup(t)
  const url=await publish()
  await owner.getByTitle('返回首页').click()
  await owner.locator('button.remove').click()
  await owner.getByText('确认删除').click()
  await owner.locator('.project-card').waitFor({state:'detached'})
  await guest.goto(url)
  await guest.getByText('无法打开分享链接').waitFor()
})

test('a stale tab cannot overwrite a newer project; its uncommitted share is revoked',async t=>{
  const {owner,turn}=await setup(t)
  const stale=await owner.context().newPage()
  stale.setDefaultTimeout(7500)
  await stale.goto(owner.url())
  await stale.locator('.checkpoint').waitFor()
  await turn()
  await stale.getByTitle('分享',{exact:true}).click()
  const created=stale.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/api/shares'))
  await stale.getByText('创建分享链接').click()
  const {id}=await (await created).json()
  await stale.locator('dialog [role=alert]').getByText(/另一个标签页/).waitFor()
  assert.equal((await owner.request.get(base+'/api/shares/'+id)).status(),404)
  await stale.reload()
  await stale.frameLocator('.stage iframe').getByText('version2').waitFor()
})
