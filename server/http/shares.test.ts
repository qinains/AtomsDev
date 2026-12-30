import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdir,mkdtemp,rm,readdir,readFile,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {AccessCodeRequired,Snapshots} from './shares.js'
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

test('new snapshots retain only independent credential digests, including public owner credentials',async t=>{
  const dir=await directory(t)
  const store=new Snapshots(dir)
  const digest=(value:string)=>createHash('sha256').update(value).digest('hex')
  for(const requireCode of [false,true]) {
    const link=await store.create({...input,requireCode})
    assert.ok(link)
    if(requireCode) assert.match(link.code!,/^[\w-]{22}$/)
    else assert.equal('code' in link,false)
    const [filename]=await readdir(dir)
    if(requireCode) assert.doesNotMatch(filename,/^[\w-]{24}\.\d{13}\.json$/)
    const raw=await readFile(join(dir,filename),'utf8')
    assert.deepEqual(JSON.parse(raw),{
      name:input.name,files,expiresAt:link.expiresAt,ownerHash:digest(link.owner),
      ...(requireCode && {codeHash:digest(link.code!)}),
    })
    const reopened=new Snapshots(dir)
    if(link.code) {
      await assert.rejects(reopened.view(link.id),AccessCodeRequired)
      await assert.rejects(reopened.view(link.id,Date.now(),link.owner),AccessCodeRequired)
      assert.equal(await reopened.revoke(link.id,link.code),false)
    }
    assert.deepEqual(await reopened.view(link.id,Date.now(),link.code),{name:input.name,files,expiresAt:link.expiresAt})
    assert.equal(await reopened.revoke(link.id,link.owner),true)
  }
})

test('protected files cannot become public on restart if the access digest is lost; cleanup and revocation still work',async t=>{
  const dir=await directory(t)
  const link=await new Snapshots(dir).create({...input,requireCode:true})
  assert.ok(link?.code)
  const path=join(dir,(await readdir(dir))[0])
  const row=JSON.parse(await readFile(path,'utf8'))
  await writeFile(path,JSON.stringify({...row,ownerHash:undefined,owner:link.owner}))
  assert.equal(await new Snapshots(dir).revoke(link.id,link.owner),false)
  for(const codeHash of [undefined,null,'broken']) {
    await writeFile(path,JSON.stringify({...row,codeHash}))
    const reopened=new Snapshots(dir)
    await assert.rejects(reopened.view(link.id),AccessCodeRequired)
    await assert.rejects(reopened.view(link.id,Date.now(),link.code),AccessCodeRequired)
  }
  const store=new Snapshots(dir)
  assert.equal(await store.revoke(link.id,link.owner),true)
  assert.deepEqual(await readdir(dir),[])
  const next=await store.create({...input,requireCode:true})
  assert.ok(next)
  await new Snapshots(dir).clean(next.expiresAt)
  assert.deepEqual(await readdir(dir),[])
})

test('pre-code snapshots remain public and revocable with their original owner',async t=>{
  const dir=await directory(t)
  const id='a'.repeat(24)
  const owner='b'.repeat(43)
  const expiresAt=Date.now()+twoWeeks
  await writeFile(join(dir,id+'.'+expiresAt+'.json'),JSON.stringify({name:'legacy',files,expiresAt,owner}))
  const store=new Snapshots(dir)
  assert.deepEqual(await store.view(id),{name:'legacy',files,expiresAt})
  assert.equal(await store.revoke(id,'wrong'),false)
  assert.equal(await store.revoke(id,owner),true)
  assert.equal(await store.view(id),null)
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

test('overlapping cleanup frees a single slot and preserves unrelated directory entries',async t=>{
  const dir=await directory(t)
  await writeFile(join(dir,'README'),'local notes')
  const store=new Snapshots(dir,1)
  const link=await store.create(input)
  assert.ok(link)
  await Promise.all([store.clean(link.expiresAt),store.clean(link.expiresAt)])
  assert.deepEqual(await readdir(dir),['README'])
  assert.ok(await store.create(input))
  assert.equal(await store.create(input),null)
})

test('a failed share cleanup returns a generic HTTP error and retains the slot for the next cleanup',async t=>{
  const dir=await directory(t)
  const id='a'.repeat(24)
  const path=join(dir,id+'.'+(Date.now()-1)+'.json')
  await mkdir(path)
  const store=new Snapshots(dir,1)
  const server=studioServer({shares:store,providers:providerRegistry({}),trustProxy:false,timeout:1000,
    limits:new RunLimits({concurrent:1,hourly:2,daily:2})},async()=>assert.fail('unexpected generation'))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close()})
  const address=server.address()
  assert.ok(address && typeof address==='object')
  const response=await fetch('http://127.0.0.1:'+address.port+'/api/shares/'+id)
  assert.equal(response.status,500)
  assert.deepEqual(await response.json(),{message:'服务端异常，请稍后重试。'})
  await rm(path,{recursive:true})
  assert.ok(await store.create(input))
})

test('invalid artifacts, blank and oversized names never write a file',async t=>{
  const dir=await directory(t)
  const store=new Snapshots(dir)
  for(const item of [null,{}, {name:' ',files},{name:'x'.repeat(81),files},
    ...[null,1,0,'true','false',{},[]].map(requireCode=>({...input,requireCode})),
    {...input,files:{'index.html':'<script>let (</script>'}},
    {...input,files:{...files,'other.txt':'text'}},{...input,files:[]}]) {
    assert.equal(await store.create(item),null)
  }
  assert.deepEqual(await readdir(dir),[])
})

test('protected links challenge visitors, separate read and revoke rights and rate-limit credential checks only',async t=>{
  const origin='https://studio.example'
  const store=new Snapshots(await directory(t))
  const server=studioServer({shares:store,providers:providerRegistry({}),
    origin,trustProxy:false,timeout:1000,limits:new RunLimits({concurrent:1,hourly:2,daily:2})},
    async()=>{throw new Error('model should not be called')})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close()})
  const address=server.address()
  assert.ok(address && typeof address==='object')
  const url='http://127.0.0.1:'+address.port+'/api/shares'
  const headers={origin,'content-type':'application/json'}
  const post={method:'POST',headers,body:JSON.stringify({...input,requireCode:true})}
  assert.equal((await fetch(url,{...post,headers:{...headers,'sec-fetch-site':'cross-site'}})).status,403)
  assert.equal((await fetch(url,{...post,body:JSON.stringify({...input,requireCode:'false'})})).status,400)
  const created=await fetch(url,post)
  assert.equal(created.status,201)
  assert.equal(created.headers.get('cache-control'),'no-store')
  assert.match(created.headers.get('x-robots-tag')!,/noindex/)
  const {id,owner,expiresAt,code}=await created.json()
  assert.match(code,/^[\w-]{22}$/)
  const endpoint=url+'/'+id
  const read=(token?:string)=>fetch(endpoint,{headers:token?{authorization:'Bearer '+token}:{}})
  const remove=(token:string)=>fetch(endpoint,{method:'DELETE',headers:{origin,authorization:'Bearer '+token}})
  for(const method of ['GET','DELETE']) {
    assert.equal((await fetch(endpoint,{method,headers:{origin,'sec-fetch-site':'same-site'}})).status,403)
  }
  assert.equal((await fetch(endpoint,{headers:{origin:'https://other.example'}})).status,403)
  for(const res of [await read(),await read('wrong'),await read(owner),await fetch(endpoint,{headers:{authorization:code}})]) {
    assert.equal(res.status,401)
    assert.deepEqual(await res.json(),{message:'需要有效的访问码。'})
    assert.equal(res.headers.get('cache-control'),'no-store')
    assert.match(res.headers.get('x-robots-tag')!,/noindex/)
  }
  assert.equal((await remove(code)).status,403)
  const view=await read(code)
  assert.equal(view.status,200)
  assert.deepEqual(await view.json(),{name:input.name,files,expiresAt})
  assert.equal(view.headers.get('cache-control'),'no-store')
  assert.match(view.headers.get('x-robots-tag')!,/noindex/)
  let limited=false
  for(let i=0;i<21;i++) {
    const response=await read('invalid')
    if(response.status===429) {
      assert.deepEqual(Object.keys(await response.json()),['message'])
      limited=true
      break
    }
    assert.equal(response.status,401)
    await response.json()
  }
  assert.ok(limited)
  assert.equal((await read()).status,401)
  const open=await store.create(input)
  assert.ok(open)
  assert.equal((await fetch(url+'/'+open.id)).status,200)
  assert.equal((await remove(owner)).status,200)
  assert.equal((await read()).status,404)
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

test('publication quota stops new snapshots without blocking reads of existing links',async t=>{
  const dir=await directory(t)
  const server=studioServer({shares:new Snapshots(dir),providers:providerRegistry({}),trustProxy:true,timeout:1000,
    limits:new RunLimits({concurrent:1,hourly:1,daily:1})},async()=>assert.fail('unexpected generation'))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close()})
  const address=server.address()
  assert.ok(address && typeof address==='object')
  const url='http://127.0.0.1:'+address.port+'/api/shares'
  const headers={'content-type':'application/json','x-real-ip':'192.0.2.48'}
  const post=()=>fetch(url,{method:'POST',headers,body:JSON.stringify(input)})
  const {id}=await (await post()).json()
  for(let i=1;i<12;i++) assert.equal((await post()).status,201)
  assert.equal((await post()).status,429)
  assert.equal((await readdir(dir)).length,12)
  assert.equal((await fetch(url+'/'+id,{headers})).status,200)
})
