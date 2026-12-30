import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdir,mkdtemp,rm,readdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Snapshots} from './shares.js'
import {studioServer} from './app.js'
import {providerRegistry} from '../providers.js'
import {RunLimits} from './limits.js'

const files={'index.html':'<main>Counter</main>'}
const input={name:'counter',files,prompt:'not included',state:{note:'not included'},versions:[1]}
const twoWeeks=14*86400000
async function directory(t:TestContext){
  const dir=await mkdtemp(join(tmpdir(),'atomsdev-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  return dir
}

test('snapshot persists across process instances; fresh reads contain only public metadata and files',async t=>{
  const dir=await directory(t)
  const store=new Snapshots(dir)
  assert.equal(await store.view('not-a-snapshot'),null)
  const now=Date.now()
  const link=await store.create(input,now)
  assert.ok(link)
  assert.equal(link.expiresAt,now+twoWeeks)
  const reopened=new Snapshots(dir)
  const view=await reopened.view(link.id)
  assert.deepEqual(view,{name:input.name,files,expiresAt:link.expiresAt})
  view!.files['index.html']='changed in memory'
  assert.deepEqual((await reopened.view(link.id))?.files,files)
  assert.equal(await reopened.revoke(link.id,'wrong'),false)
  assert.deepEqual((await reopened.view(link.id))?.files,files)
  assert.equal(await reopened.revoke(link.id,link.owner),true)
  assert.equal(await reopened.revoke(link.id,link.owner),true)
  assert.equal(await reopened.view(link.id),null)
  assert.deepEqual(await readdir(dir),[])
})

test('expiry is enforced on read and background cleanup only removes expired snapshots',async t=>{
  const dir=await directory(t)
  const store=new Snapshots(dir)
  const now=Date.now()
  const a=await store.create(input,now)
  const b=await store.create(input,now+1)
  assert.ok(a && b)
  assert.ok(await store.view(a.id,a.expiresAt-1))
  assert.equal(await store.view(a.id,a.expiresAt),null)
  assert.ok(await store.view(b.id,a.expiresAt))
  await store.clean(b.expiresAt)
  assert.deepEqual(await readdir(dir),[])
})

test('parallel publication respects storage capacity; removal releases a slot',async t=>{
  const dir=await directory(t)
  const store=new Snapshots(dir,2)
  const created=(await Promise.all(Array.from({length:6},()=>store.create(input)))).filter(x=>x!==null)
  assert.equal(created.length,2)
  assert.notEqual(created[0].id,created[1].id)
  assert.deepEqual((await readdir(dir)).length,2)
  await store.revoke(created[0].id,created[0].owner)
  assert.ok(await store.create(input))
})

test('snapshot storage recovers from interrupted writes and missing files without leaking capacity',async t=>{
  const dir=await directory(t)
  const store=new Snapshots(dir,1)
  await store.clean()
  await rm(dir,{recursive:true})
  await assert.rejects(store.create(input),{code:'ENOENT'})
  await mkdir(dir)
  const link=await store.create(input)
  assert.ok(link)
  const path=join(dir,link.id+'.'+link.expiresAt+'.json')
  await writeFile(path,'{"name":"incomplete')
  assert.equal(await store.view(link.id),null)
  await rm(path)
  await store.clean(link.expiresAt)
  assert.ok(await store.create(input))
})

test('invalid artifacts, blank and oversized names never write a file',async t=>{
  const dir=await directory(t)
  const store=new Snapshots(dir)
  for(const item of [null,{}, {name:' ',files},{name:'x'.repeat(81),files},
    {...input,files:{'index.html':'<script>let (</script>'}},
    {...input,files:{...files,'other.txt':'text'}},{...input,files:[]}]) {
    assert.equal(await store.create(item),null)
  }
  assert.deepEqual(await readdir(dir),[])
})

test('HTTP sharing is independent of model, owner-only revoke, all reads no-store',async t=>{
  const origin='https://studio.example'
  const server=studioServer({shares:new Snapshots(await directory(t)),providers:providerRegistry({}),
    origin,trustProxy:false,timeout:1000,limits:new RunLimits({concurrent:1,hourly:2,daily:2})},
    async()=>{throw new Error('model should not be called')})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close()})
  const address=server.address()
  assert.ok(address && typeof address==='object')
  const url='http://127.0.0.1:'+address.port+'/api/shares'
  const options={method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(input)}
  const generate=await fetch(new URL('/api/generate',url),options)
  assert.equal(generate.status,503)
  assert.equal((await generate.json()).code,'unconfigured')
  assert.equal((await fetch(url,{headers:{origin}})).status,405)
  assert.equal((await fetch(url,{...options,headers:{origin}})).status,415)
  assert.equal((await fetch(url,{...options,headers:{origin:'https://unexpected.example'}})).status,403)
  const chunked=new ReadableStream({
    start(controller){
      controller.enqueue(new Uint8Array(512*1024))
      controller.enqueue(new Uint8Array(1))
      controller.close()
    },
  })
  const streaming={...options,body:chunked,duplex:'half'}
  const overLimit=await fetch(url,streaming)
  assert.equal(overLimit.status,400)
  assert.equal(overLimit.headers.get('connection'),'close')
  assert.ok((await overLimit.json()).message)
  assert.equal((await fetch(url,{...options,body:'invalid'})).status,400)
  const response=await fetch(url,options)
  assert.equal(response.status,201)
  const {id,owner,expiresAt}=await response.json()
  const read=await fetch(url+'/'+id)
  assert.equal(read.headers.get('cache-control'),'no-store')
  assert.deepEqual(await read.json(),{name:'counter',expiresAt,files})
  assert.equal((await fetch(url+'/'+id,{method:'DELETE',headers:{origin}})).status,403)
  assert.equal((await fetch(url+'/'+id,{method:'DELETE',headers:{origin,authorization:'Bearer '+owner}})).status,200)
  assert.equal((await fetch(url+'/'+id)).status,404)
})
