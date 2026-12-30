import {after, before, test} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'

const origin=process.env.BASE_URL || 'http://127.0.0.1:17843'
const text={id:'text',label:'文本模型',model:'text-model',protocol:'chat'}
const vision={id:'vision',label:'视觉模型',model:'vision-model',protocol:'chat',vision:true}
let browser
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})})
after(async()=>{await browser?.close()})

async function setup(t,providers=[text,vision],width=1280) {
  const page=await browser.newPage({viewport:{width,height:800}})
  page.setDefaultTimeout(5000)
  const requests=[]
  const errors=[]
  page.on('pageerror',err=>errors.push(err.message))
  t.after(async()=>{
    await page.close()
    assert.deepEqual(errors,[])
  })
  await page.route('**/api/config',route=>route.fulfill({json:{
    model:text.model,defaultProvider:text.id,providers,tools:[],
  }}))
  await page.route('**/api/generate',route=>{
    const body=route.request().postDataJSON()
    requests.push(body)
    if(body.prompt==='模拟失败') return route.fulfill({status:429,json:{message:'请求过多'}})
    const result={files:{'index.html':'<h1>成功</h1>'},reply:'生成完成',state:{}}
    return route.fulfill({body:JSON.stringify({type:'done',result})+'\n'})
  })
  await page.goto(origin)
  await page.getByTitle(text.model).waitFor()
  const input=page.locator('input[type=file]')
  const chips=page.locator('.attachment-chip')
  const send=page.getByTitle('发送需求')
  const prompt=page.locator('#idea')
  return {page,input,chips,send,prompt,requests}
}

const sample={name:'notes.txt',mimeType:'text/plain',buffer:Buffer.from('参考文本 <b>不是 HTML</b>')}

test('file input, plain text preview, remove and drag/drop; no request without a prompt',async t=>{
  const {page,input,chips,send,prompt,requests}=await setup(t)
  await input.setInputFiles(sample)
  await chips.getByText(sample.name).waitFor()
  assert.ok(await send.isDisabled())
  await chips.locator('.attachment-view').click()
  const pre=page.locator('dialog pre')
  assert.equal(await pre.textContent(),sample.buffer.toString())
  assert.equal(await pre.locator('b').count(),0)
  await page.keyboard.press('Escape')
  await chips.getByTitle('移除附件').click()
  assert.equal(await chips.count(),0)
  await prompt.evaluate(el=>{
    const dataTransfer=new DataTransfer()
    dataTransfer.items.add(new File(['拖放需求'],'plan.txt',{type:'text/plain'}))
    el.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer}))
  })
  await chips.getByText('plan.txt').waitFor()
  await prompt.fill('生成示例')
  await send.click()
  await page.locator('.checkpoint').waitFor()
  assert.equal(requests.length,1)
  assert.equal(requests[0].attachments[0].text,'拖放需求')
  assert.equal(await chips.count(),0)
  await page.locator('.turn').getByText('plan.txt',{exact:true}).waitFor()
  await page.reload()
  await page.locator('.turn').getByText('plan.txt',{exact:true}).waitFor()
  await prompt.fill('不带附件')
  await send.click()
  await page.locator('.checkpoint').nth(1).waitFor()
  assert.ok(!('attachments' in requests[1]))
})

async function pasteImages(input,count) {
  await input.evaluate(async(el,n)=>{
    const clipboardData=new DataTransfer()
    const canvas=document.createElement('canvas')
    canvas.width=canvas.height=32
    for(let i=0;i<n;i++) {
      const ctx=canvas.getContext('2d')
      ctx.fillStyle=i?'blue':'red'
      ctx.fillRect(0,0,32,32)
      const blob=await new Promise(resolve=>canvas.toBlob(resolve))
      clipboardData.items.add(new File([blob],'paste-'+i+'.png',{type:'image/png'}))
    }
    el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData}))
  },count)
}

test('pasting multiple images gates submission by vision capabilities, including on mobile',async t=>{
  const {page,prompt,chips,send,requests}=await setup(t,[text,vision],340)
  await prompt.fill('按参考图构建')
  await pasteImages(prompt,2)
  await chips.nth(1).waitFor()
  await page.getByText(/切换.*识图/).waitFor()
  assert.ok(await send.isDisabled())
  await prompt.press('Enter')
  assert.equal(requests.length,0)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await chips.first().locator('.attachment-view').click()
  await page.locator('dialog img').evaluate(el=>el.decode())
  await page.keyboard.press('Escape')
  const picker=page.getByRole('button',{name:'选择模型'})
  await picker.click()
  await page.getByRole('dialog').getByText(vision.label,{exact:true}).click()
  assert.ok(await send.isEnabled())
  await picker.click()
  assert.ok(await page.locator('.provider-option').filter({hasText:text.label}).isDisabled())
  await page.keyboard.press('Escape')
  await send.click()
  await page.locator('.checkpoint').waitFor({state:'attached'})
  assert.equal(requests.length,1)
  assert.equal(requests[0].providerId,vision.id)
  assert.equal(requests[0].attachments.length,2)
  for(const item of requests[0].attachments) assert.match(item.dataURL,/^data:image\//)
  assert.notEqual(requests[0].attachments[0].dataURL,requests[0].attachments[1].dataURL)
})

test('without a vision provider, users can remove an image and submit existing text; count limits preserve accepted files',async t=>{
  const {page,input,prompt,chips,send,requests}=await setup(t,[text])
  await input.setInputFiles(sample)
  await chips.waitFor()
  await prompt.fill('构建')
  await pasteImages(prompt,1)
  await chips.nth(1).waitFor()
  await page.getByText(/移除图片/).waitFor()
  assert.ok(await send.isDisabled())
  await chips.nth(1).getByTitle('移除附件').click()
  assert.ok(await send.isEnabled())
  await input.setInputFiles(Array.from({length:4},(_,i)=>({...sample,name:i+'.txt'})))
  await page.locator('.attachment-error').waitFor()
  assert.equal(await chips.count(),1)
  assert.equal(requests.length,0)
})

test('workspace failures preserve files for review and retry, success clears them',async t=>{
  const {page,input,chips,send,prompt,requests}=await setup(t)
  await prompt.fill('新应用')
  await send.click()
  await page.locator('.checkpoint').waitFor()
  await input.setInputFiles(sample)
  await chips.waitFor()
  await prompt.fill('模拟失败')
  await send.click()
  await page.getByText('重试',{exact:true}).waitFor()
  await chips.getByText(sample.name).waitFor()
  await prompt.fill('修改需求')
  await page.getByText('重试',{exact:true}).click()
  await page.locator('.checkpoint').nth(1).waitFor()
  assert.deepEqual(requests[2].attachments,requests[1].attachments)
  assert.equal(await chips.count(),0)
})

test('a removed attachment from a failed run cannot reappear on refresh',async t=>{
  const {page,input,chips,send,prompt}=await setup(t)
  await input.setInputFiles(sample)
  await chips.waitFor()
  await prompt.fill('模拟失败')
  await send.click()
  await page.getByText('重试',{exact:true}).waitFor()
  await chips.getByTitle('移除附件').click()
  await page.reload()
  await page.getByTitle(text.model).waitFor()
  assert.equal(await chips.count(),0)
  assert.equal(await prompt.inputValue(),'模拟失败')
})

test('refresh while sending attachments reuses the same run and clears payloads after success',async t=>{
  const {page,input,chips,send,prompt}=await setup(t)
  const calls=[]
  const wait=Promise.withResolvers()
  t.after(()=>wait.resolve())
  await page.route('**/api/generate',async route=>{
    const r=route.request()
    calls.push({id:r.headers()['x-run-id'],method:r.method(),body:r.postDataJSON()})
    if(r.method()==='POST') await wait.promise
    const result={files:{'index.html':'<p>ready</p>'},reply:'ready',state:{}}
    await route.fulfill({body:JSON.stringify({type:'done',result})+'\n'}).catch(()=>{})
  })
  await input.setInputFiles(sample)
  await chips.waitFor()
  await prompt.fill('参考附件')
  const first=page.waitForRequest(r=>r.url().endsWith('/api/generate'))
  await send.click()
  await first
  await page.reload()
  await page.locator('.checkpoint').waitFor()
  wait.resolve()
  assert.deepEqual(calls.map(c=>c.method),['POST','GET'])
  assert.equal(calls[0].id,calls[1].id)
  assert.equal(calls[0].body.attachments[0].text,sample.buffer.toString())
  assert.equal(calls[1].body,null)
  const saved=await page.evaluate(()=>new Promise((resolve,reject)=>{
    const open=indexedDB.open('atomsdev.studio')
    open.onsuccess=()=>{
      const read=open.result.transaction('projects').objectStore('projects').getAll()
      read.onsuccess=()=>{open.result.close();resolve(JSON.stringify(read.result))}
      read.onerror=()=>reject(read.error)
    }
  }))
  assert.ok(saved.includes(sample.name))
  assert.ok(!saved.includes(sample.buffer.toString()))
})

test('switching projects while a file is being read discards stale parse results',async t=>{
  const {page,input,chips,send,prompt,requests}=await setup(t)
  await prompt.fill('第一份项目')
  await send.click()
  await page.locator('.checkpoint').waitFor()
  await page.getByTitle('返回首页').click()
  // Hold just this file's bytes behind a barrier instead of racing a large file.
  await page.evaluate(size=>{
    const read=Blob.prototype.arrayBuffer
    const pending=Promise.withResolvers()
    window.finishRead=pending.resolve
    Blob.prototype.arrayBuffer=async function() {
      const bytes=await read.call(this)
      if(this.size===size) {
        window.startedRead=true
        await pending.promise
      }
      return bytes
    }
  },sample.buffer.length)
  await prompt.fill('第二份项目')
  await input.setInputFiles(sample)
  await page.waitForFunction(()=>window.startedRead)
  assert.ok(await send.isDisabled())
  await page.locator('.project-card').click()
  await page.locator('.checkpoint').waitFor()
  await page.evaluate(()=>window.finishRead())
  await prompt.fill('不使用上一份附件')
  await send.click()
  await page.locator('.checkpoint').nth(1).waitFor()
  assert.equal(await chips.count(),0)
  assert.ok(!('attachments' in requests[1]))
})

test('truncation is visible in the chip and in the reviewed payload; failed parsing requires acknowledgment',async t=>{
  const {page,input,chips,send,prompt,requests}=await setup(t)
  await prompt.fill('使用展示内容')
  await input.setInputFiles({...sample,buffer:Buffer.from('x'.repeat(12001))})
  await chips.getByText('已截断').waitFor()
  await chips.locator('.attachment-view').click()
  assert.equal((await page.locator('dialog pre').textContent()).length,12000)
  await page.keyboard.press('Escape')
  await input.setInputFiles({...sample,buffer:Buffer.alloc(0)})
  await page.locator('.attachment-error').waitFor()
  assert.ok(await send.isDisabled())
  await page.getByTitle('关闭附件提示').click()
  await send.click()
  await page.locator('.checkpoint').waitFor()
  assert.equal(requests[0].attachments.length,1)
  assert.ok(requests[0].attachments[0].truncated)
  assert.equal(requests[0].attachments[0].text.length,12000)
})
