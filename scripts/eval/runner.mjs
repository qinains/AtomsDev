import {randomUUID} from 'node:crypto'
import {renderDocument} from '../../src/preview/render.ts'
import {bootstrap,validSnapshot} from '../../src/preview/bridge.ts'

const modelFailures = new Set(['truncated','no_tool','budget','validation','malformed','history'])

export async function verifyInBrowser(browser, files, verify, {width=1100,capture}={}) {
  const page = await browser.newPage({serviceWorkers:'block'})
  try {
    page.setDefaultTimeout(3000)
    await page.route('**/*', route => route.abort())
    let broken = false
    page.on('pageerror', () => { broken = true })
    await page.setContent('<style>body{margin:0}iframe{display:block;border:0}</style><iframe sandbox="allow-scripts allow-forms" height="800"></iframe>')
    const element = page.locator('iframe')
    async function mount(snapshot) {
      const token = randomUUID()
      const html = renderDocument(files,{bridge:bootstrap(token,snapshot)})
      await element.evaluate((frame,{html,token,width,snapshot})=>{
        window.ready=false
        frame.onload=()=>{window.ready=true}
        window.snapshot=snapshot
        window.onmessage=event=>{
          if(event.source!==frame.contentWindow || event.origin!=='null') return
          if(event.data?.token===token && event.data.kind==='save') window.snapshot=event.data.data
          if(event.data?.kind==='flush') window.flushed=event.data.id
        }
        frame.width=String(width)
        frame.srcdoc=html
      },{html,token,width,snapshot})
      await page.waitForFunction(()=>window.ready)
    }
    async function reload() {
      // Wait behind already posted storage updates before replacing the document.
      const id=randomUUID()
      await page.frameLocator('iframe').locator('body').evaluate((_,id)=>parent.postMessage({kind:'flush',id},'*'),id)
      await page.waitForFunction(id=>window.flushed===id,id)
      const snapshot=await page.evaluate(()=>window.snapshot)
      if(typeof snapshot!=='string' || !validSnapshot(snapshot)) throw Error('Invalid storage snapshot')
      await mount(snapshot)
    }
    await mount('[]')
    if(capture) await capture(await element.screenshot({animations:'disabled'}))
    try {
      await verify(page.frameLocator('iframe'),{reload})
      return broken ? 'runtime' : null
    } catch (error) {
      if (page.isClosed() || !browser.isConnected()) throw error
      if (broken) return 'runtime'
      if (['TimeoutError','AssertionError'].includes(error.name) || error.message.includes('strict mode violation')) return 'interaction'
      throw error
    }
  } finally { await page.close() }
}

// A fixed, external oracle decides success. Never copy generated text or
// browser diagnostics into a repair instruction or a regression report.
export function prompts(task) {
  return [task.prompt,...(task.followups??(task.followup?[task.followup]:[]))]
}

export async function evaluateCase(task, trial, {run, verify, repair = false, attachments, onTurn}) {
  const start = performance.now()
  const row = {id:task.id,trial,input:0,output:0,repairs:0,turns:0}
  let candidate
  const result = (status,reason) => ({...row,status,reason,ms:Math.round(performance.now()-start)})
  async function turn(prompt) {
    row.turns++
    onTurn?.(row.turns)
    let metered = false
    try {
      candidate = await run({
        prompt,files:candidate?.files??{},state:candidate?.state,signal:AbortSignal.timeout(240000),
        attachments:row.turns===1 || row.repairs ? attachments : undefined,
      },event=>{
        if(event.type!=='usage') return
        metered = true
        for(const key of ['input','output']) if(row[key]!==null) row[key]+=event[key]
      })
    } finally {
      if (!metered) row.input = row.output = null
    }
  }
  try {
    if(task.seed) {
      row.seedFailure=await verify(task.seed,task.verify,'seed')
      if(!row.seedFailure) return result('error','invalid_seed')
      candidate={files:task.seed}
    }
    for (const prompt of prompts(task)) await turn(prompt)
    let issue = await verify(candidate.files,task.verify,'initial')
    if (issue && repair) {
      row.firstFailure = issue
      row.repairs = 1
      await turn('实际浏览器验收未通过。请检查事件绑定、文案和状态更新，修复问题，保留原始需求：'+
        prompts(task).join('\n'))
      issue = await verify(candidate.files,task.verify,'repaired')
    }
    return issue ? result('fail',issue) : result('pass','ok')
  } catch (e) {
    if (modelFailures.has(e.code)) return result('fail',e.code)
    return result('error',['provider','stream'].includes(e.code)?e.code:e.name==='TimeoutError'?'timeout':'harness')
  }
}
