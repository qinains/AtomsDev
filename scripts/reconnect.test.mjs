import {chromium} from 'playwright'
import {test} from 'node:test'
import assert from 'node:assert/strict'

const event = JSON.stringify({type:'tool',name:'read_files',detail:'原始片段'})+'\n'
const done = JSON.stringify({type:'done',result:{files:{'index.html':'<p>恢复成功</p>'},state:{},reply:'OK'}})+'\n'

async function studio(t,handler) {
  const b=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
  t.after(()=>b.close())
  const page=await b.newPage()
  page.setDefaultTimeout(6000)
  const calls=[]
  await page.route('**/api/generate',r=>{
    const req=r.request()
    const headers=req.headers()
    calls.push({method:req.method(),id:headers['x-run-id'],cursor:headers['x-run-cursor']})
    return handler(r,calls.length)
  })
  await page.goto(process.env.BASE_URL||'http://127.0.0.1:17843')
  await page.locator('#idea').fill('请保留本次修改')
  await page.getByTitle('发送需求').click()
  return {page,calls}
}

test('reconnect discards partial packet, ignores heartbeats and uses the next event cursor',async t=>{
  const {page,calls}=await studio(t,(route,n)=>route.fulfill({body:n===1?'\n'+event+'{"type":':done}))
  await page.locator('.checkpoint').waitFor()
  assert.match(calls[0].id,/^[a-f0-9-]{36}$/)
  assert.deepEqual(calls.map(c=>c.method),['POST','GET'])
  assert.deepEqual(calls[1],{id:calls[0].id,method:'GET',cursor:'1'})
  assert.equal(await page.locator('.checkpoint').count(),1)
  await page.locator('.turn .steps summary').click()
  await page.getByText('原始片段',{exact:false}).first().waitFor()
  assert.equal(await page.getByText('原始片段',{exact:false}).count(),1)
})

test('reload mid-run resumes from zero without a second paid request',async t=>{
  const gate=Promise.withResolvers()
  t.after(gate.resolve)
  const {page,calls}=await studio(t,async(route,n)=>{
    if(n===1) await gate.promise
    await route.fulfill({body:event+done}).catch(()=>{})
  })
  await page.waitForURL(/#.+/)
  await page.getByTitle('停止生成').waitFor()
  page.on('dialog',d=>d.accept())
  await page.reload()
  await page.locator('.checkpoint').waitFor()
  assert.equal(calls.length,2)
  assert.deepEqual(calls[1],{id:calls[0].id,method:'GET',cursor:'0'})
  gate.resolve()
  await page.reload()
  await page.frameLocator('.stage iframe').getByText('恢复成功').waitFor()
  assert.equal(calls.length,2)
})

test('after extended offline time the client still checks for a completed original run',async t=>{
  const gate=Promise.withResolvers()
  t.after(gate.resolve)
  const {page,calls}=await studio(t,async(route,n)=>{
    if(n===1) await gate.promise
    await route.fulfill({body:event+done}).catch(()=>{})
  })
  await page.waitForURL(/#.+/)
  await page.context().setOffline(true)
  await page.getByText('已离线，正在等待网络恢复').first().waitFor()
  await page.clock.setFixedTime(new Date(Date.now()+70000))
  gate.resolve()
  await page.context().setOffline(false)
  await page.locator('.checkpoint').waitFor()
  assert.deepEqual(calls.map(c=>c.method),['POST','GET'])
})

test('lost initial response never repeats POST; missing run keeps a retryable draft',async t=>{
  const {page,calls}=await studio(t,(route,n)=>n===1?route.abort('connectionreset'):route.fulfill({status:404,json:{}}))
  await page.getByRole('alert').waitFor()
  assert.deepEqual(calls.map(c=>c.method),['POST','GET'])
  assert.equal(await page.locator('#idea').inputValue(),'请保留本次修改')
  await page.reload()
  await page.getByTitle('发送需求').waitFor()
  assert.equal(calls.length,2)
  assert.equal(await page.locator('#idea').inputValue(),'请保留本次修改')
})

test('a missing model configuration is not mistaken for a network failure or lost run',async t=>{
  const {page,calls}=await studio(t,route=>route.fulfill({status:503,
    json:{code:'unconfigured',message:'服务端未配置模型密钥。'}}))
  await page.getByRole('alert').getByText(/未配置模型密钥/).waitFor()
  assert.deepEqual(calls.map(c=>c.method),['POST'])
  assert.equal(await page.locator('#idea').inputValue(),'请保留本次修改')
})

test('a gateway timeout retains the run ID; manual retry checks the existing task instead of billing twice',async t=>{
  const second=Promise.withResolvers()
  t.after(second.resolve)
  const {page,calls}=await studio(t,async(route,n)=>{
    if(n===2) await second.promise
    if(n<3) return route.fulfill({status:502,body:'Bad gateway'})
    return route.fulfill({body:done})
  })
  await page.waitForFunction(()=>document.body.innerText.includes('正在接回原任务'))
  await page.clock.setFixedTime(new Date(Date.now()+65000))
  second.resolve()
  await page.getByRole('alert').getByText(/连接未恢复/).waitFor()
  await page.getByRole('button',{name:'重试'}).click()
  await page.locator('.checkpoint').waitFor()
  assert.deepEqual(calls.map(c=>c.method),['POST','GET','GET'])
  assert.equal(new Set(calls.map(c=>c.id)).size,1)
})

test('offline cancellation interrupts the reconnect wait even if cancellation cannot reach the server',async t=>{
  const gate=Promise.withResolvers()
  t.after(gate.resolve)
  const {page,calls}=await studio(t,async(route,n)=>{
    if(n===1) await gate.promise
    await route.abort().catch(()=>{})
  })
  await page.waitForURL(/#.+/)
  await page.context().setOffline(true)
  await page.getByText('已离线，正在等待网络恢复').first().waitFor()
  await page.getByTitle('停止生成').click()
  await page.getByTitle('发送需求').waitFor()
  gate.resolve()
  await page.context().setOffline(false)
  await page.reload()
  await page.getByTitle('发送需求').waitFor()
  assert.equal(await page.locator('#idea').inputValue(),'请保留本次修改')
  assert.deepEqual(calls.filter(c=>c.method!=='DELETE').map(c=>c.method),['POST'])
})

test('partial assistant text is streamed, not saved as a completed version; browser back stays on the active task',async t=>{
  const gate=Promise.withResolvers()
  t.after(gate.resolve)
  const {page,calls}=await studio(t,async(route,n)=>{
    if(n===1) return route.fulfill({body:JSON.stringify({type:'delta',text:'正在汇总更改'})+'\n'})
    await gate.promise
    return route.fulfill({body:done})
  })
  await page.getByText('正在汇总更改',{exact:true}).waitFor()
  const url=page.url()
  await page.goBack()
  await page.waitForURL(url)
  assert.equal(await page.locator('.checkpoint').count(),0)
  gate.resolve()
  await page.locator('.checkpoint').waitFor()
  assert.equal(await page.getByText('正在汇总更改',{exact:true}).count(),0)
  assert.equal(calls[1].cursor,'1')
})

test('invalid build or non-JSON service errors expose a retryable draft, never a fake version',async t=>{
  const {page,calls}=await studio(t,(route,n)=>n===1?route.fulfill({status:500,body:'unexpected content'}):
    route.fulfill({body:JSON.stringify({type:'done',result:{files:{},proposal:'wrong mode'}})+'\n'}))
  await page.getByRole('alert').getByText(/生成服务暂时不可用/).waitFor()
  await page.getByRole('button',{name:'重试'}).click()
  await page.getByRole('alert').getByText(/未获得可用应用/).waitFor()
  assert.equal(await page.locator('.checkpoint').count(),0)
  assert.equal(await page.locator('#idea').inputValue(),'请保留本次修改')
  assert.deepEqual(calls.map(c=>c.method),['POST','POST'])
  assert.notEqual(calls[0].id,calls[1].id)
})

test('user stop explicitly cancels the active server task and prevents reload replay',async t=>{
  const gate=Promise.withResolvers()
  t.after(gate.resolve)
  const {page,calls}=await studio(t,async(route,n)=>{
    if(n===1) await gate.promise
    await route.fulfill({body:done}).catch(()=>{})
  })
  await page.waitForURL(/#.+/)
  const deleted=page.waitForRequest(r=>r.method()==='DELETE' && r.url().endsWith('/api/generate'))
  await page.getByTitle('停止生成').click()
  await deleted
  await page.getByTitle('发送需求').waitFor()
  gate.resolve()
  await page.reload()
  await page.getByTitle('发送需求').waitFor()
  assert.deepEqual(calls.map(c=>c.method),['POST','DELETE'])
  assert.equal(calls[0].id,calls[1].id)
  assert.equal(await page.locator('.checkpoint').count(),0)
})
