import {test} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {evaluateCase, verifyInBrowser} from './runner.mjs'

const task={id:'edit',prompt:'build',followup:'modify'}
const built={files:{'index.html':'<p>Ready</p>'},state:{keep:[1]}}
const score=(run,verify,repair=false)=>evaluateCase(task,1,{run,verify,repair})

test('fixed prompts, inherited files/state, optional repair and metering are independent of model self-assessment',async()=>{
  const requests=[]
  let checks=0
  const metrics=await score(async(input,emit)=>{
    requests.push(input)
    emit({type:'usage',input:100,output:11})
    emit({type:'usage',input:50,output:4})
    return {...built,reply:'All tests pass'}
  },async()=>++checks===1?'interaction':null,true)
  assert.deepEqual(requests.map(r=>r.prompt).slice(0,2),['build','modify'])
  assert.deepEqual(requests[0].files,{})
  assert.deepEqual(requests[1].state,built.state)
  assert.deepEqual(requests[2].files,built.files)
  assert.equal(requests.length,3)
  assert.equal(metrics.status,'pass')
  assert.equal(metrics.repairs,1)
  assert.equal(metrics.input,450)
  assert.equal(metrics.output,45)
  assert.equal(metrics.firstFailure,'interaction')
  assert.doesNotMatch(JSON.stringify(metrics),/index.html|Ready|tests pass/)
})

test('no repair by default, at most one with opt-in, unreported usage is unknown',async()=>{
  for(const repair of [false,true]){
    const result=await score(async()=>built,async()=>'interaction',repair)
    assert.equal(result.status,'fail')
    assert.equal(result.repairs,Number(repair))
    assert.equal(result.output,null)
    assert.equal(result.reason,'interaction')
  }
})

test('infrastructure errors are not mistaken for model failures and reports contain no raw exceptions',async()=>{
  for(const [code,status] of [['validation','fail'],['no_tool','fail'],['provider','error'],['stream','error'],['unexpected','error']]){
    const result=await score(async()=>{throw Object.assign(Error('sensitive raw data'),{code})},async()=>null,true)
    assert.equal(result.status,status)
    assert.equal(result.repairs,0)
    assert.doesNotMatch(JSON.stringify(result),/sensitive/)
  }
  const offline=await score(async()=>built,async()=>{throw Error('lost browser')},true)
  assert.equal(offline.status,'error')
  assert.equal(offline.repairs,0)
})

test('real production renderer isolates model output, checks interaction and reports runtime errors',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
  t.after(()=>browser.close())
  const files={'index.html':'<button onclick="this.textContent=123">Go</button>'}
  const verify=async frame=>{
    await frame.getByRole('button',{name:'Go'}).click()
    await frame.getByRole('button',{name:'123'}).waitFor()
    assert.equal(await frame.locator('body').evaluate(()=>self.origin),'null')
  }
  assert.equal(await verifyInBrowser(browser,files,verify),null)
  assert.equal(await verifyInBrowser(browser,{...files,'app.js':'throw Error("broken")'},verify),'runtime')
  assert.equal(await verifyInBrowser(browser,files,async()=>assert.fail('wrong output')),'interaction')
  assert.equal(browser.contexts().length,0)
})
