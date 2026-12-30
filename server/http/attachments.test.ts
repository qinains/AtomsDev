import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {studioServer} from './app.js'
import {RunLimits} from './limits.js'
import {providerRegistry} from '../providers.js'
import type {Attachment} from '../../shared.js'

const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const image={kind:'image',name:'graphic.png',dataURL:'data:image/png;base64,'+png}
const doc={kind:'text',name:'需求.txt',text:'按钮变为橙色',truncated:true}
const profiles=[
  {id:'plain',protocol:'chat',apiKeyEnv:'KEY',model:'text-only'},
  {id:'picture',protocol:'responses',apiKeyEnv:'KEY',model:'multi',vision:true},
]

test('vision is explicitly opted in for custom endpoints and advertised for the sample deployment',()=>{
  const providers=providerRegistry({AI_PROVIDERS:JSON.stringify(profiles),KEY:'fixture'})
  assert.ok(!providers.manifest.providers[0].vision)
  assert.equal(providers.manifest.providers[1].vision,true)
  assert.throws(()=>providerRegistry({AI_PROVIDERS:JSON.stringify([{...profiles[0],vision:'false'}]),KEY:'fixture'}))
  assert.ok(providerRegistry({AI_PROVIDERS_FILE:'deploy/providers.deepseek.json',DEEPSEEK_API_KEY:'fixture'})
    .manifest.providers.every(profile=>profile.vision))
  assert.ok(providerRegistry({DEEPSEEK_API_KEY:'fixture'}).manifest.providers[0].vision)
  assert.ok(!providerRegistry({DEEPSEEK_API_KEY:'fixture',MODEL_BASE_URL:'https://example.invalid'}).manifest.providers[0].vision)
})

test('gateway validates attachments before admission; only an opted-in model receives bounded inline images',async t=>{
  const providers=providerRegistry({AI_PROVIDERS:JSON.stringify(profiles),KEY:'fixture'})
  const seen:(Attachment[]|undefined)[]=[]
  const server=studioServer({providers,trustProxy:false,timeout:1000,
    limits:new RunLimits({concurrent:1,hourly:2,daily:2})},async input=>{
    seen.push(input.attachments)
    return {files:{'index.html':'<p>ready</p>'},state:{},reply:'ready'}
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close()})
  const address=server.address()
  assert.ok(address && typeof address==='object')
  const url='http://127.0.0.1:'+address.port+'/api/generate'
  const post=(attachments:unknown,providerId='picture',id=randomUUID())=>fetch(url,{
    method:'POST',headers:{'content-type':'application/json','x-run-id':id},
    body:JSON.stringify({prompt:'参考附件',providerId,attachments,vision:true}),
  })
  const large=Buffer.from(png,'base64')
  large.writeUInt32BE(50000,16)
  // JFIF header with a 1 by 50000 baseline frame.
  const tall=Buffer.from('ffd8ffe000104a46494600010100000100010000ffc0000b08c350000101011100ffd9','hex')
  const long={...doc,text:'a'.repeat(12000)}
  for(const payload of [null,{},'no',[null],[{kind:'tool'}],Array(5).fill(doc),[image,image,image],
    [long,long,doc],[{...doc,name:'a\nb'}],[{...doc,text:' '}],[{...doc,truncated:1}],
    [{...doc,text:'a'.repeat(12001)}],[{...doc,role:'system'}],
    ...['https://example.invalid','data:image/png;base64,AAAA','data:image/png;base64,'+large.toString('base64'),
      'data:image/png;base64,'+png.slice(0,12),'data:image/jpeg;base64,/9j/2Q==',
      'data:image/jpeg;base64,'+tall.toString('base64'),
      'data:image/svg+xml;base64,'+png,'data:image/jpeg;base64,'+png,image.dataURL+'=',
      'data:image/png;base64,'+'A'.repeat(720000)].map(dataURL=>[{...image,dataURL}])]) {
    const response=await post(payload)
    assert.equal(response.status,400)
    assert.doesNotMatch(await response.text(),/按钮变为橙色|base64/)
  }
  const rejected=await post([image],'plain')
  assert.equal(rejected.status,400)
  assert.match(await rejected.text(),/图片/)
  assert.equal(seen.length,0)
  const id=randomUUID()
  const accepted=await post([doc,image],'picture',id)
  assert.equal(accepted.status,200)
  const reply=await accepted.text()
  assert.doesNotMatch(reply,/按钮变为橙色|base64|graphic\.png/)
  assert.equal(await (await fetch(url,{headers:{'x-run-id':id}})).text(),reply)
  assert.equal((await post([long,long],'plain')).status,200)
  assert.deepEqual(seen,[[doc,image],[long,long]])
})
