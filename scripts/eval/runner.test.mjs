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

test('a ten-turn case carries the previous files and state and reports the first failing turn',async()=>{
  const prompts=Array.from({length:10},(_,i)=>'brief '+i)
  const calls=[]
  const metrics=await evaluateCase({id:'memory',prompt:prompts[0],followups:prompts.slice(1)},1,{
    async run(input,emit){
      calls.push(input)
      emit({type:'usage',input:1,output:2})
      return {files:{'index.html':input.prompt},state:{turn:calls.length}}
    },
    async verify(files){ assert.equal(files['index.html'],prompts[9]);return null },
  })
  assert.deepEqual(calls.map(c=>c.prompt),prompts)
  assert.deepEqual(calls[9].state,{turn:9})
  assert.equal(calls[9].files['index.html'],prompts[8])
  assert.equal(metrics.status,'pass')
  assert.equal(metrics.turns,10)
  assert.equal(metrics.output,20)
  const unavailable=await evaluateCase(task,1,{async run(input){
    if(input.state) throw Object.assign(Error(),{code:'provider'})
    return built
  }})
  assert.equal(unavailable.turns,2)
  assert.equal(unavailable.status,'error')
})

test('repair fixture must fail its oracle before spending; a fresh candidate is checked independently',async()=>{
  const seeded={id:'repair',seed:{'index.html':'<p>bad</p>'},prompt:'fix it'}
  let requests=0
  const hooks={run:async input=>{requests++;assert.deepEqual(input.files,seeded.seed);return built},
    verify:async files=>files===seeded.seed?'runtime':null}
  const invalid=await evaluateCase(seeded,1,{...hooks,verify:async()=>null})
  assert.equal(invalid.status,'error')
  assert.equal(invalid.reason,'invalid_seed')
  assert.equal(requests,0)
  const fixed=await evaluateCase(seeded,1,hooks)
  assert.equal(fixed.seedFailure,'runtime')
  assert.equal(fixed.status,'pass')
  assert.equal(requests,1)
})

test('real attachments go to the requested turn only, not the report or an unrelated next turn',async()=>{
  const calls=[]
  const files=[{kind:'text',name:'sample.xlsx',text:'private fixture'}]
  const row=await evaluateCase(task,1,{attachments:files,run:async req=>{calls.push(req);return built},verify:async()=>null})
  assert.deepEqual(calls[0].attachments,files)
  assert.equal(calls[1].attachments,undefined)
  assert.doesNotMatch(JSON.stringify(row),/private fixture/)
})

test('mobile verification remounts a new preview using only the bounded storage bridge',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
  t.after(()=>browser.close())
  const files={'index.html':'<button onclick="localStorage.setItem(1,42);this.textContent=99">Set</button><output></output>',
    'app.js':'document.querySelector("output").textContent=localStorage.getItem(1)||"Empty"'}
  const verify=async (frame,{reload})=>{
    assert.equal(await frame.locator('body').evaluate(()=>innerWidth),390)
    await frame.getByText('Empty').waitFor()
    await frame.getByText('Set').click()
    await reload()
    await frame.getByText('Set').waitFor()
    await frame.getByText('42',{exact:true}).waitFor()
  }
  for(let i=0;i<2;i++) assert.equal(await verifyInBrowser(browser,files,verify,{width:390}),null)
})
