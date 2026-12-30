import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {providerRegistry} from '../providers.js'
import {studioServer} from './app.js'
import {RunLimits} from './limits.js'
import type {AgentInput} from '../../shared.js'

const chat={id:'chat',protocol:'chat',model:'chat-model',apiKeyEnv:'CHAT_KEY',tokenField:'max_tokens'}
const responses={id:'openai',protocol:'responses',model:'test-model',apiKeyEnv:'CHAT_KEY'}
const coding={
  id:'coding',protocol:'anthropic',label:'Coding Plan',model:'agent-model',apiKeyEnv:'CODING_KEY',
  baseURL:'https://gateway.invalid/anthropic/v1/',
  headers:{'User-Agent':'AtomsDev/1.0 (claude-compatible)','X-Project':{env:'PROJECT_ID'}},
}
const configure=(profiles:unknown,settings={})=>providerRegistry({
  CHAT_KEY:'fixture-chat',CODING_KEY:'fixture-coding',PROJECT_ID:'fixture-project',
  AI_PROVIDERS:JSON.stringify(profiles),...settings,
})

test('legacy DeepSeek configuration and no automatic use of unrelated AI keys',()=>{
  const keys={OPENAI_API_KEY:'other',ANTHROPIC_API_KEY:'other'}
  assert.equal(providerRegistry(keys).manifest.providers.length,0)
  const legacy=providerRegistry({...keys,DEEPSEEK_API_KEY:'fixture-ds'})
  assert.deepEqual(legacy.manifest,{model:'deepseek-flash',defaultProvider:'deepseek',
    providers:[{id:'deepseek',model:'deepseek-flash',label:'DeepSeek',protocol:'chat',vision:true}]})
  assert.equal(legacy.resolve()?.apiKey,'fixture-ds')
  assert.equal(legacy.resolve()?.baseURL,'https://api.deepseek.com')
})

test('deployment file registers working demo protocol choices without publishing headers',()=>{
  const registry=providerRegistry({AI_PROVIDERS_FILE:'deploy/providers.deepseek.json',DEEPSEEK_API_KEY:'fixture'})
  assert.equal(registry.manifest.defaultProvider,'deepseek')
  assert.deepEqual(registry.manifest.providers.map(p=>p.protocol),['chat','responses','anthropic'])
  assert.match(registry.resolve('deepseek-messages')?.headers?.['user-agent']??'',/claude/)
  assert.doesNotMatch(JSON.stringify(registry.manifest),/fixture|claude|user-agent|api\.deepseek|_KEY/i)
})

test('explicit profiles, same vendor different protocol, custom header env references and isolated auth',()=>{
  const registry=configure([chat,responses,coding],{AI_DEFAULT_PROVIDER:'openai'})
  assert.equal(registry.resolve()?.model,responses.model)
  assert.equal(registry.resolve('chat')?.tokenField,'max_tokens')
  assert.equal(registry.resolve('openai')?.baseURL,'https://api.openai.com/v1')
  const target=registry.resolve('coding')!
  assert.equal(target.baseURL,'https://gateway.invalid/anthropic/v1')
  assert.equal(target.apiKey,'fixture-coding')
  assert.equal(target.headers?.['user-agent'],coding.headers['User-Agent'])
  assert.equal(target.headers?.['x-project'],'fixture-project')
  assert.equal(registry.resolve('chat')?.headers?.['x-project'],undefined)
  assert.equal(registry.resolve('__proto__'),undefined)
  assert.equal(configure([{...coding,baseURL:undefined}]).resolve()?.baseURL,'https://api.anthropic.com/v1')
  assert.equal(configure([{...chat,baseURL:'http://localhost:9001/v1'}]).resolve()?.baseURL,'http://localhost:9001/v1')
})

test('invalid profiles fail closed at startup; never echo a JSON fragment or secret in errors',()=>{
  for(const entry of [null, [], [chat,chat], [123], ...[
    {id:'bad id'}, {protocol:'unknown'}, {apiKeyEnv:'MISSING'}, {model:''}, {apiKey:'sensitive'},
    {apiKeyEnv:'VITE_PUBLIC_KEY'}, {baseURL:'not a URL'}, {label:'bad\nlabel'},
    {baseURL:'http://gateway.invalid'}, {baseURL:'https://a:sensitive@gateway.invalid'},
    {baseURL:'https://gateway.invalid?key=sensitive'}, {tokenField:'other'}, {header:{'X':'wrong'}},
  ].map(p=>[{...chat,...p}])]) {
    assert.throws(()=>configure(entry),e=>e instanceof Error && !e.message.includes('sensitive'))
  }
  assert.throws(()=>configure([chat],{AI_DEFAULT_PROVIDER:'absent'}))
  assert.throws(()=>providerRegistry({AI_PROVIDERS:'[{"sensitive"'}),e=>e instanceof Error && !e.message.includes('sensitive'))
  assert.throws(()=>configure([chat],{AI_PROVIDERS_FILE:'unknown'}))
})

test('invalid, conflicting or reserved provider headers are rejected before contacting the model',()=>{
  for(const headers of [[],null,{'X-Test':'bad\r\nvalue'}, {'X-Test':0}, {'X-Test':{env:'BAD'}},
    {'User-Agent':'first','user-agent':'second'}, {'Bad header':'value'},
    ...['host','Connection','content-Length','CONTENT-TYPE','X-API-key','AUTHORIZATION','anthropic-version',
      'cookie','proxy-authorization','transfer-encoding','origin','x-forwarded-for'].map(name=>({[name]:'private'}))]) {
    assert.throws(()=>configure([{...coding,headers}]),e=>e instanceof Error && !e.message.includes('private'))
  }
  assert.throws(()=>configure([coding],{PROJECT_ID:'private\nvalue'}))
})

test('HTTP accepts only registered IDs, keeps credentials private, reattaches to original provider and shares quotas',async t=>{
  const providers=configure([coding,chat,responses],{AI_DEFAULT_PROVIDER:'openai'})
  const inputs:AgentInput[]=[]
  const server=studioServer({providers,trustProxy:false,timeout:1000,
    limits:new RunLimits({concurrent:1,hourly:2,daily:2})},async input=>{
    inputs.push(input)
    return {reply:input.model,files:{'index.html':'<p>ok</p>'},state:{}}
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close()})
  const address=server.address()
  assert.ok(address && typeof address==='object')
  const url='http://127.0.0.1:'+address.port
  const config=await (await fetch(url+'/api/config')).json()
  assert.deepEqual(config,{model:'test-model',defaultProvider:'openai',providers:[
    {id:'coding',label:'Coding Plan',model:'agent-model',protocol:'anthropic'},
    {id:'chat',label:'chat-model',model:'chat-model',protocol:'chat'},
    {id:'openai',label:'test-model',model:'test-model',protocol:'responses'},
  ]})
  const post=(providerId?:unknown,id=randomUUID())=>fetch(url+'/api/generate',{method:'POST',
    headers:{'content-type':'application/json','x-run-id':id,'X-Project':'untrusted'},
    body:JSON.stringify({providerId,prompt:'x',apiKey:'untrusted',headers:{'X-Project':'untrusted'},
      baseURL:'https://untrusted.invalid',protocol:'chat',model:'untrusted'})})
  for(const invalid of ['missing','',null,[],{},42,'constructor']) assert.equal((await post(invalid)).status,400)
  const id=randomUUID()
  const original=await (await post('coding',id)).text()
  assert.match(original,/agent-model/)
  assert.doesNotMatch(original,/fixture|CODING_KEY|gateway|untrusted/)
  assert.equal(await (await post('chat',id)).text(),original)
  const resumed=await fetch(url+'/api/generate',{headers:{'x-run-id':id}})
  assert.equal(await resumed.text(),original)
  assert.equal(inputs.length,1)
  assert.equal(inputs[0].headers?.['x-project'],'fixture-project')
  assert.equal(inputs[0].apiKey,'fixture-coding')
  assert.equal(inputs[0].protocol,'anthropic')
  assert.equal(inputs[0].baseURL,'https://gateway.invalid/anthropic/v1')
  assert.equal((await post()).status,200)
  assert.equal(inputs[1].protocol,'responses')
  assert.equal((await post('chat')).status,429)
})
