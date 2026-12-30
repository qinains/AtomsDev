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
  const publish=async()=>{
    await owner.getByTitle('分享',{exact:true}).click()
    const request = owner.waitForRequest(req=>req.url().endsWith('/api/shares')&&req.method()==='POST')
    await owner.getByText('创建分享链接').click()
    const data=(await request).postDataJSON()
    assert.equal(data.name,'Counter')
    assert.deepEqual(Object.keys(data).sort(),['files','name'])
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
