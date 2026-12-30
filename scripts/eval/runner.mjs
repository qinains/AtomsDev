import {randomUUID} from 'node:crypto'
import {renderDocument} from '../../src/preview/render.ts'
import {bootstrap} from '../../src/preview/bridge.ts'

const modelFailures = new Set(['truncated','no_tool','budget','validation','malformed','history'])

export async function verifyInBrowser(browser, files, verify) {
  const page = await browser.newPage({serviceWorkers:'block'})
  try {
    page.setDefaultTimeout(3000)
    await page.route('**/*', route => route.abort())
    let broken = false
    page.on('pageerror', () => { broken = true })
    const html = renderDocument(files,{bridge:bootstrap(randomUUID(),'[]')})
    await page.setContent('<iframe sandbox="allow-scripts allow-forms" width="1100" height="800"></iframe>')
    await page.locator('iframe').evaluate((frame,html) => { frame.srcdoc = html },html)
    try {
      await verify(page.frameLocator('iframe'))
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
export async function evaluateCase(task, trial, {run, verify, repair = false}) {
  const start = performance.now()
  const row = {id:task.id,trial,input:0,output:0,repairs:0}
  let candidate
  const result = (status,reason) => ({...row,status,reason,ms:Math.round(performance.now()-start)})
  async function turn(prompt) {
    let metered = false
    try {
      candidate = await run({prompt,files:candidate?.files??{},state:candidate?.state,signal:AbortSignal.timeout(240000)},event=>{
        if(event.type!=='usage') return
        metered = true
        for(const key of ['input','output']) if(row[key]!==null) row[key]+=event[key]
      })
    } finally {
      if (!metered) row.input = row.output = null
    }
  }
  try {
    await turn(task.prompt)
    if(task.followup) await turn(task.followup)
    let issue = await verify(candidate.files,task.verify)
    if (issue && repair) {
      row.firstFailure = issue
      row.repairs = 1
      await turn('实际浏览器验收未通过。请检查事件绑定、文案和状态更新，修复问题，保留原始需求：'+
        task.prompt+' '+(task.followup??''))
      issue = await verify(candidate.files,task.verify)
    }
    return issue ? result('fail',issue) : result('pass','ok')
  } catch (e) {
    if (modelFailures.has(e.code)) return result('fail',e.code)
    return result('error',['provider','stream'].includes(e.code)?e.code:e.name==='TimeoutError'?'timeout':'harness')
  }
}
