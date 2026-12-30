import {readFileSync} from 'node:fs'
import type {AgentInput,ProviderInfo} from '../shared.js'

type Env=Record<string,string|undefined>
type Connection=Pick<AgentInput,'protocol'|'baseURL'|'model'|'apiKey'|'headers'|'tokenField'> & {vision:boolean}
const endpoints={
  chat:'https://api.openai.com/v1',
  responses:'https://api.openai.com/v1',
  anthropic:'https://api.anthropic.com/v1',
}
const fields=['id','protocol','model','label','apiKeyEnv','baseURL','headers','tokenField','vision']
const reserved=/^(?:authorization|x-api-key|anthropic-version|anthropic-dangerous-direct-browser-access|host|cookie|origin|referer|forwarded|x-real-ip|via|accept|accept-encoding|content-.+|connection|expect|keep-alive|te|trailer|transfer-encoding|upgrade|proxy-.+|x-forwarded-.+|sec-.+)$/i
const record=(v:unknown):v is Record<string,unknown>=>!!v && typeof v==='object' && !Array.isArray(v)
const validText=(v:unknown):v is string=>typeof v==='string' && v.length>0 && v.length<=160 &&
  v.trim()===v && !/[\0-\x1f\x7f]/.test(v)

function invalid(field:string):never {
  // Do not include raw JSON, environment values or upstream URLs in startup errors.
  throw Error('Invalid AI provider configuration: '+field)
}

function fromEnv(name:unknown,env:Env,field:string) {
  if(typeof name!=='string' || !/^[A-Z_][A-Z_0-9]*$/.test(name) || name.startsWith('VITE_')) invalid(field)
  const value=env[name]
  if(!value || !value.trim() || /[^\x20-\x7e]/.test(value)) invalid(field+' (check '+name+')')
  return value.trim()
}

function headers(input:unknown,env:Env,field:string) {
  if(input===undefined) return
  if(!record(input) || Object.keys(input).length>32) invalid(field)
  const result:Record<string,string>={}
  for(const [key,raw] of Object.entries(input)) {
    const name=key.toLowerCase()
    if(!/^[a-z0-9][a-z0-9_-]{0,80}$/.test(name) || reserved.test(name) || Object.hasOwn(result,name)) invalid(field)
    const value=record(raw) && Object.keys(raw).length===1 ? fromEnv(raw.env,env,field) : raw
    if(typeof value!=='string'|| !value.trim() || value.length>4096 || /[^\x20-\x7e]/.test(value)) invalid(field)
    result[name]=value.trim()
  }
  return result
}

function endpoint(base:unknown,field:string) {
  if(typeof base!=='string' || !URL.canParse(base)) invalid(field)
  const url=new URL(base)
  const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname)
  if((url.protocol!=='https:' && !(local && url.protocol==='http:')) ||
    url.username || url.password || /[?#]/.test(base)) invalid(field)
  return url.href.replace(/\/+$/,'')
}

function profiles(env:Env) {
  if(env.AI_PROVIDERS_FILE && env.AI_PROVIDERS) invalid('use AI_PROVIDERS_FILE or AI_PROVIDERS, not both')
  if(!env.AI_PROVIDERS_FILE && !env.AI_PROVIDERS) {
    if(!env.DEEPSEEK_API_KEY) return []
    const model=env.MODEL||'deepseek-flash'
    const baseURL=env.MODEL_BASE_URL||'https://api.deepseek.com'
    return [{id:'deepseek',protocol:'chat',apiKeyEnv:'DEEPSEEK_API_KEY',
      label:env.MODEL_BASE_URL ? undefined : 'DeepSeek',model,baseURL,
      vision:model==='deepseek-flash' && /^https:\/\/api\.deepseek\.com(\/v1)?\/?$/.test(baseURL)}]
  }
  let parsed:unknown
  try {
    parsed=JSON.parse(env.AI_PROVIDERS_FILE ? readFileSync(env.AI_PROVIDERS_FILE,'utf8') : env.AI_PROVIDERS!)
  } catch {invalid('AI_PROVIDERS / AI_PROVIDERS_FILE (expected readable JSON)')}
  if(!Array.isArray(parsed)||!parsed.length||parsed.length>64) invalid('profiles')
  return parsed as unknown[]
}

export function providerRegistry(env:Env) {
  const connections=new Map<string,Connection>()
  const providers:ProviderInfo[]=[]
  for(const [i,p] of profiles(env).entries()) {
    const path='profiles['+i+']'
    if(!record(p) || Object.keys(p).some(key=>!fields.includes(key))) invalid(path)
    const {id,model,protocol,tokenField,vision=false}=p
    if(typeof vision!=='boolean') invalid(path+'.vision')
    if(typeof id!=='string'||!/^[a-zA-Z0-9][\w.-]{0,63}$/.test(id)||connections.has(id)) invalid(path+'.id')
    if(protocol!=='chat' && protocol!=='responses' && protocol!=='anthropic') invalid(path+'.protocol')
    if(!validText(model)) invalid(path+'.model')
    const label=p.label===undefined ? model : p.label
    if(!validText(label)) invalid(path+'.label')
    if(tokenField!==undefined && (protocol!=='chat' ||
      (tokenField!=='max_tokens' && tokenField!=='max_completion_tokens'))) invalid(path+'.tokenField')
    const baseURL=endpoint(p.baseURL===undefined ? endpoints[protocol] : p.baseURL,path+'.baseURL')
    const apiKey=fromEnv(p.apiKeyEnv,env,path+'.apiKeyEnv')
    connections.set(id,{model,protocol,baseURL,apiKey,tokenField,vision,headers:headers(p.headers,env,path+'.headers')})
    providers.push({id,label,model,protocol,...(vision && {vision})})
  }
  const defaultProvider=env.AI_DEFAULT_PROVIDER || providers[0]?.id
  if(defaultProvider && !connections.has(defaultProvider)) invalid('AI_DEFAULT_PROVIDER')
  const resolve=(id=defaultProvider)=>connections.get(id)
  const manifest={providers,defaultProvider,model:resolve()?.model??''}
  return {manifest,resolve}
}

export type ProviderRegistry=ReturnType<typeof providerRegistry>
