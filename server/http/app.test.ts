import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {studioServer} from './app.js'
import {providerRegistry} from '../providers.js'
import {RunLimits} from './limits.js'
import {AgentError} from '../agent/errors.js'

test('hourly client, daily global and in-flight limits are independent',()=>{
  const limits = new RunLimits({concurrent:1,hourly:1,daily:2})
  const done = limits.reserve('a',0)!
  assert.equal(limits.reserve('b',0),null)
  done()
  done()
  assert.equal(limits.reserve('a',0),null)
  const next = limits.reserve('a',3600000)!
  next()
  assert.equal(limits.reserve('b',3600000),null)
  assert.ok(limits.reserve('b',86400000))
})

test('mode, website target and confirmed plan are validated before quota and pinned to the run',async t=>{
  const calls:unknown[]=[]
  const server=studioServer({providers:providerRegistry({DEEPSEEK_API_KEY:'fixture'}),trustProxy:false,timeout:1000,
    limits:new RunLimits({concurrent:1,hourly:2,daily:2})},async ({mode,target,plan})=>{
    calls.push({mode,target,plan})
    return {files:{},reply:'',state:null,proposal:mode==='plan'?'1. 布局\n2. 交互':undefined}
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close()})
  const address=server.address()
  assert.ok(address && typeof address==='object')
  const post=(body:object)=>fetch('http://127.0.0.1:'+address.port+'/api/generate',{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify({prompt:'主页',...body})})
  for(const body of [{mode:'other'},{mode:null},{target:'video'},{plan:{}},{plan:' '},
    {plan:'x'.repeat(2001)},{mode:'plan',plan:'wrong'}]) assert.equal((await post(body)).status,400)
  assert.match(await (await post({mode:'plan',target:'web'})).text(),/proposal/)
  assert.equal((await post({plan:'确认',target:'web'})).status,200)
  assert.deepEqual(calls,[
    {mode:'plan',target:'web',plan:undefined},
    {mode:'build',target:'web',plan:'确认'},
  ])
  assert.equal((await post({mode:'plan'})).status,429)
})

test('gateway validates inputs before reserving; response events are ordered and failures are redacted',async t=>{
  const origin = 'https://app.example'
  const server = studioServer({providers:providerRegistry({DEEPSEEK_API_KEY:'private-fixture',MODEL:'test'}),origin,trustProxy:false,timeout:1000,
    limits:new RunLimits({concurrent:1,hourly:3,daily:3})},async (input,emit)=>{
    if (input.prompt==='fail') throw new Error(input.apiKey)
    if (input.prompt==='limit') throw new AgentError('truncated')
    emit({type:'plan',tasks:['step']})
    return {reply:input.prompt,files:{'index.html':'<p>hi</p>'},state:{}}
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close()})
  const address = server.address()
  assert.ok(address && typeof address==='object')
  const url = 'http://127.0.0.1:'+address.port
  const post = (body:object, host=origin)=>fetch(url+'/api/generate',{method:'POST',
    headers:{origin:host,'content-type':'application/json'},body:JSON.stringify(body)})
  assert.deepEqual(await (await fetch(url+'/api/config')).json(),{model:'test',defaultProvider:'deepseek',
    providers:[{id:'deepseek',model:'test',protocol:'chat',label:'DeepSeek'}]})
  assert.equal((await fetch(url+'/.env')).status,404)
  assert.equal((await post({prompt:'test'},'https://unknown.example')).status,403)
  for(const body of [{prompt:''},{prompt:'x'.repeat(4001)},{prompt:'x',files:{'bad.txt':'abc'}},{prompt:'x',files:{'app.js':2}}]) {
    assert.equal((await post(body)).status,400)
  }
  const lines = (await (await post({prompt:'ok'})).text()).trim().split('\n').map(s=>JSON.parse(s))
  assert.deepEqual(lines.map(r=>r.type),['status','plan','done'])
  assert.equal(lines.at(-1).result.reply,'ok')
  const failed = await (await post({prompt:'fail'})).text()
  assert.match(failed,/error/)
  assert.doesNotMatch(failed,/private-fixture/)
  const limited = await (await post({prompt:'limit'})).text()
  assert.match(limited,/truncated/)
  assert.match(limited,/上限/)
  assert.equal((await post({prompt:'ok'})).status,429)
})
