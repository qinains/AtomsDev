import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { generate } from '../agent/index.js'
import type { Provider } from '../agent/provider.js'
import { providerRegistry } from '../providers.js'
import { studioServer } from './app.js'
import { RunLimits } from './limits.js'
import { Checkpoints } from './checkpoints.js'
import { WorkingHistory } from '../agent/history.js'

test('bounded retention frees an abandoned draft on expiry, not a more recent checkpoint',t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']})
  const store=new Checkpoints(20,1)
  const point={files:{},history:new WorkingHistory(undefined,()=>{}),repairs:0,steps:7,continuations:1}
  const saved=store.save('one',point)!
  assert.equal(store.lookup(saved.id,'one'),point)
  assert.equal(store.lookup(saved.id,'two'),undefined)
  assert.equal(store.save('two',point),undefined)
  t.mock.timers.tick(20)
  assert.equal(store.lookup(saved.id,'one'),undefined)
  const next=store.save('two',point)!
  assert.ok(store.discard(next.id))
})

const request = { prompt:'计数器', files:{}, plan:'点击加一', attachments:[{kind:'text',name:'test.txt',text:'attachment body'}] }
const lines = async (res:Response) => (await res.text()).trim().split('\n').filter(Boolean).map(s=>JSON.parse(s))
const action = (name:string, args:object, tokens:number) => ({
  text:'', tokens, calls:[{id:randomUUID(),type:'function' as const,function:{name,arguments:JSON.stringify(args)}}],
})

async function setup(t:TestContext, repeat:boolean|'read'=false, budget=12) {
  const limits = new RunLimits({concurrent:1,hourly:budget,daily:budget})
  const calls:Parameters<Provider['complete']>[0][]=[]
  let inspections=0
  const provider:Provider = {
    async complete(call) {
      calls.push(call)
      if (repeat==='read') return action('read_files',{paths:['index.html']},100)
      if (repeat || calls.length===1) return action('inspect',{},13000)
      const change=calls.length===2
        ? {path:'index.html',content:'<button>draft-only</button>'}
        : {path:'app.js',content:'document.querySelector("button").onclick=()=>{}'}
      return action('save_project',{changes:[change],plan:['Build','Verify'],reply:'ok',keep:[],note:'test'},12000)
    },
  }
  const server=studioServer({providers:providerRegistry({DEEPSEEK_API_KEY:'fake-key'}),limits,trustProxy:false,timeout:3000},
    (input,emit)=>generate(input,emit,{provider,tools:[{name:'inspect',parameters:{},description:'test',
      run(){inspections++;return 'private-evidence'}}]}))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close()})
  const addr=server.address()
  assert.ok(addr && typeof addr==='object')
  const url='http://127.0.0.1:'+addr.port+'/api/generate'
  const post=(extra:object={},id:string=randomUUID())=>fetch(url,{
    method:'POST',headers:{'content-type':'application/json','x-run-id':id},
    body:JSON.stringify({...request,...extra}),
  })
  return {post,url,calls,limits,inspections:()=>inspections}
}

test('the third identical file read returns a resumable loop pause, not a budget exhaustion notice',async t=>{
  const f=await setup(t,'read')
  const end=(await lines(await f.post())).at(-1)
  assert.equal(end.checkpoint.reason,'repeated_read')
  assert.equal(end.checkpoint.steps,3)
})

test('budget pause resumes the working draft and prior evidence once, preserving quota and replay semantics',async t=>{
  const f=await setup(t)
  const first=randomUUID()
  const packets=await lines(await f.post({},first))
  const end=packets.at(-1)
  assert.equal(end.code,'budget')
  const point=end.checkpoint
  assert.deepEqual(Object.keys(point).sort(),['expiresAt','id','steps'])
  assert.equal(point.steps,2)
  assert.ok(point.expiresAt>Date.now())
  assert.doesNotMatch(JSON.stringify(packets),/fake-key|private-evidence|draft-only|attachment body/)
  assert.deepEqual(await lines(await fetch(f.url,{headers:{'x-run-id':first}})),packets)
  const body={continueFrom:point.id}
  for (const change of [{prompt:'changed'},{plan:'different'},{target:'web'},{attachments:[]},{files:{'index.html':'other'}},{state:{}}]) {
    assert.equal((await f.post({...body,...change})).status,410)
  }
  const release=f.limits.reserve('other')
  assert.ok(release)
  assert.equal((await f.post(body)).status,429)
  release()
  const next=randomUUID()
  const [a,b]=await Promise.all([f.post(body,next),f.post(body,next)])
  const resumed=await lines(a)
  assert.deepEqual(await lines(b),resumed)
  assert.equal(f.calls.length,3)
  assert.equal(f.inspections(),1)
  const messages=JSON.stringify(f.calls[2].messages)
  assert.match(messages,/private-evidence/)
  assert.match(messages,/draft-only/)
  assert.match(messages,/attachment body/)
  const result=resumed.at(-1).result
  assert.match(result.files['index.html'],/draft-only/)
  assert.match(result.files['app.js'],/onclick/)
  assert.equal(result.state.turns.length,1)
  assert.doesNotMatch(JSON.stringify(result.state),/private-evidence|draft-only|attachment body/)
  const used=await f.post(body)
  assert.equal(used.status,410)
  assert.equal((await used.json()).code,'checkpoint_expired')
  assert.equal(f.calls.length,3)
})

test('abandoning a pause invalidates it, and untrusted checkpoint fields cannot start work',async t=>{
  const f=await setup(t)
  for (const invalid of ['',7,{files:{}},'not-an-id']) assert.equal((await f.post({continueFrom:invalid})).status,400)
  for (const mode of ['goal','plan']) assert.equal((await f.post({mode,plan:undefined,continueFrom:randomUUID()})).status,400)
  assert.equal((await fetch(f.url,{method:'DELETE',headers:{'x-checkpoint-id':'invalid'}})).status,400)
  assert.equal((await f.post({continueFrom:randomUUID()})).status,410)
  assert.equal(f.calls.length,0)
  const {checkpoint}= (await lines(await f.post())).at(-1)
  const drop=()=>fetch(f.url,{method:'DELETE',headers:{'x-checkpoint-id':checkpoint.id}})
  assert.equal((await drop()).status,200)
  assert.equal((await drop()).status,404)
  assert.equal((await f.post({continueFrom:checkpoint.id})).status,410)
  assert.equal(f.calls.length,2)
})

test('a looping tool cannot accumulate unbounded checkpoints or trigger automatic continuations',async t=>{
  const f=await setup(t,true)
  const first=(await lines(await f.post())).at(-1)
  assert.equal(first.checkpoint.steps,2)
  const second=(await lines(await f.post({continueFrom:first.checkpoint.id}))).at(-1)
  assert.equal(second.checkpoint.steps,4)
  const last=(await lines(await f.post({continueFrom:second.checkpoint.id}))).at(-1)
  assert.equal(last.code,'budget')
  assert.equal(last.checkpoint,undefined)
  assert.equal(f.calls.length,6)
})

test('checkpoint capacity returns a plain budget error without evicting an earlier resumable job',async t=>{
  const f=await setup(t,true,18)
  const points=[]
  for(let i=0;i<16;i++) points.push((await lines(await f.post())).at(-1).checkpoint.id)
  const full=(await lines(await f.post())).at(-1)
  assert.equal(full.code,'budget')
  assert.equal(full.checkpoint,undefined)
  const resumed=(await lines(await f.post({continueFrom:points[0]}))).at(-1)
  assert.equal(resumed.checkpoint.steps,4)
  assert.equal(f.calls.length,36)
})
