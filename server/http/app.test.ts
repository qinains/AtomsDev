import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {connect} from 'node:net'
import {mkdir,mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {studioServer} from './app.js'
import {providerRegistry} from '../providers.js'
import {RunLimits} from './limits.js'
import {AgentError} from '../agent/errors.js'

test('generation 429 gives a precise Retry-After only for timed quotas, never starts a model',async t=>{
  let now=0, calls=0
  class ClockLimits extends RunLimits {
    override tryReserve(client:string){return super.tryReserve(client,now)}
  }
  const limits=new ClockLimits({concurrent:2,perClient:1,minute:1,hourly:2,daily:5})
  const server=studioServer({providers:providerRegistry({DEEPSEEK_API_KEY:'fixture'}),trustProxy:true,timeout:1000,limits},
    async()=>{calls++;return {files:{},reply:'',state:null}})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close()})
  const address=server.address()
  assert.ok(address && typeof address==='object')
  const denied=async(client:string,message:string,retry:string|null=null)=>{
    const response=await fetch('http://127.0.0.1:'+address.port+'/api/generate',{method:'POST',
      headers:{'content-type':'application/json','x-real-ip':client},body:JSON.stringify({prompt:'private-request'})})
    assert.equal(response.status,429)
    assert.equal(response.headers.get('retry-after'),retry)
    assert.deepEqual(await response.json(),{message})
  }
  const a=limits.reserve('A',now)!, anonymous=limits.reserve('unknown',now)!
  now=60000
  await denied('C','当前生成任务较多，请稍后重试。')
  await denied('','你已有生成任务正在进行，请等任务结束后重试。')
  anonymous()
  await denied('A','你已有生成任务正在进行，请等任务结束后重试。')
  a()
  limits.reserve('C',now)!()
  now=102001
  await denied('C','本分钟生成次数已用完，约 18 秒后可重试。','18')
  now=120000
  limits.reserve('C',now)!()
  await denied('C','本小时生成次数已用完，约 59 分钟后可重试。','3540')
  limits.reserve('B',now)!()
  await denied('C','全站 24 小时生成额度已用完，约 24 小时后可重试。','86280')
  assert.equal(calls,0)
})

test('HTTP adapters fail closed on missing URLs and never rewrite already committed responses',async t=>{
  const server=studioServer({providers:providerRegistry({}),trustProxy:false,timeout:1000,
    limits:new RunLimits({concurrent:1,hourly:1,daily:1})},async()=>assert.fail('unexpected generation'))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close()})
  const address=server.address()
  assert.ok(address && typeof address==='object')
  const url='http://127.0.0.1:'+address.port+'/api/config'
  server.prependOnceListener('request',req=>{req.url=undefined})
  assert.equal((await fetch(url)).status,404)
  server.prependOnceListener('request',(_req,res)=>{
    res.writeHead(503,{'Content-Type':'text/plain'})
    res.write('maintenance')
  })
  const maintenance=await fetch(url)
  assert.equal(maintenance.status,503)
  assert.equal(await maintenance.text(),'maintenance')
  assert.equal((await fetch(url)).status,200)
})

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
  for(const body of [{prompt:''},{prompt:'x'.repeat(4001)},{prompt:'x',files:{'bad.txt':'abc'}},{prompt:'x',files:{'app.js':2}},
    {prompt:'x',state:'中'.repeat(180000)}]) {
    const invalid=await post(body)
    assert.equal(invalid.status,400)
    assert.ok((await invalid.json()).message)
  }
  // The declared size alone must be sufficient: no waiting for a slow upload.
  const upload=connect(address.port,'127.0.0.1')
  try {
    let response=''
    upload.on('data',data=>{
      response+=data
      if(response.includes('\r\n\r\n')) upload.emit('headers')
    })
    upload.write(['POST /api/generate HTTP/1.1','Host: 127.0.0.1','Origin: '+origin,
      'Content-Type: application/json','Connection: keep-alive','Content-Length: '+(2*1024*1024+1),'','{'].join('\r\n'))
    await once(upload,'headers',{signal:AbortSignal.timeout(2000)})
    assert.match(response,/^HTTP\/1\.1 400/)
    assert.match(response,/connection: close/i)
  } finally { upload.destroy() }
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

test('a failed quota commit starts no generation, consumes no lease and recovers after storage is restored',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'atoms-ledger-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=join(dir,'ledger.json')
  const limits=new RunLimits({concurrent:1,hourly:1,daily:1,file})
  const providers=providerRegistry({DEEPSEEK_API_KEY:'fixture'})
  let calls=0
  const server=studioServer({providers,limits,timeout:1000,trustProxy:false},async()=>{
    calls++
    return {files:{},reply:'ready',state:null}
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close()})
  const address=server.address()
  assert.ok(address && typeof address==='object')
  const post=()=>fetch('http://127.0.0.1:'+address.port+'/api/generate',{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify({prompt:'private-request'})})
  await mkdir(file+'.tmp')
  const error=await post()
  assert.equal(error.status,500)
  assert.doesNotMatch(await error.text(),/private-request|ledger|fixture/)
  assert.equal(calls,0)
  await rm(file+'.tmp',{recursive:true})
  assert.match(await (await post()).text(),/"type":"done"/)
  assert.equal((await post()).status,429)
  assert.equal(calls,1)
})
