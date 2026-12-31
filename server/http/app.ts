import {createServer,type IncomingMessage,type ServerResponse} from 'node:http'
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {screenIds,type AgentEvent,type AgentResult} from '../../shared.js'
import {BudgetPaused,type GenerationInput} from '../agent/checkpoint.js'
import {checkSize} from '../agent/validate.js'
import {AgentError} from '../agent/errors.js'
import {validGoalRequest} from '../agent/goal.js'
import type {ProviderRegistry} from '../providers.js'
import {RunLimits,type Denial} from './limits.js'
import {validAttachments} from './attachments.js'
import {RunPool,type ReplayOptions,type RunStream} from './runs.js'
import {AccessCodeRequired,type Snapshots} from './shares.js'

type Runner = (input:GenerationInput, emit:(e:AgentEvent)=>void)=>Promise<AgentResult>
type Config = {
  providers:ProviderRegistry
  origin?:string; trustProxy:boolean; timeout:number; limits:RunLimits; replay?:ReplayOptions
  shares?:Snapshots; tools?:import('../../shared.js').ToolInfo[]
}

function json(res:ServerResponse,status:number,object:unknown) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
  res.end(JSON.stringify(object))
}

const maxBytes = 512*1024
const validId = (id:unknown):id is string => typeof id==='string' && /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(id)
async function body(req:IncomingMessage,res:ServerResponse,limit=maxBytes) {
  // Never reuse a connection with an unread request body or drain an unbounded upload.
  const tooLarge=()=>{
    res.setHeader('Connection','close')
    return null
  }
  if (Number(req.headers['content-length'])>limit) return tooLarge()
  let size = 0
  const parts:Buffer[] = []
  for await (const part of req.iterator({destroyOnReturn:false})) {
    size += part.length
    if (size>limit) return tooLarge()
    parts.push(part)
  }
  return JSON.parse(Buffer.concat(parts).toString())
}
async function readInput(req:IncomingMessage,res:ServerResponse) {
  const raw = await body(req,res,2*1024*1024)
  const {attachments=[],...payload} = raw
  if(Buffer.byteLength(JSON.stringify(payload))>maxBytes || !validAttachments(attachments)) return null
  const {prompt,files={},intent,state,providerId,mode='build',target='app',plan,goal,continueFrom} = payload
  if (typeof prompt!=='string' || !prompt.trim() || prompt.length>4000 ||
    !files || typeof files!=='object' || Array.isArray(files)) return null
  if(intent!==undefined) {
    if(intent!=='author-plugin' || Object.keys(files).length ||
      Object.keys(raw).some(key=>!['intent','prompt','files','providerId'].includes(key))) return null
    return {intent,prompt:prompt.trim(),files,providerId}
  }
  if(!['plan','build','goal'].includes(mode) || !['web','app',...screenIds].includes(target)) return null
  if(continueFrom!==undefined && (!validId(continueFrom) || mode==='plan' || (mode==='goal' && !goal))) return null
  if(plan!==undefined && (mode!=='build'||typeof plan!=='string'||!plan.trim()||plan.length>2000)) return null
  checkSize(files,target)
  if(!validGoalRequest({mode,goal,plan,files})) return null
  return {prompt:prompt.trim(),files,state,providerId,attachments,mode,target,plan,goal,continueFrom}
}

function client(req:IncomingMessage,config:Config) {
  const forwarded = req.headers['x-real-ip']
  return (config.trustProxy && typeof forwarded==='string' ? forwarded : req.socket.remoteAddress) || 'unknown'
}

const publishLimits = new RunLimits({concurrent:4,daily:100,hourly:12})
const accessLimits = new RunLimits({concurrent:16,daily:10000,hourly:120,minute:20})
async function share(req:IncomingMessage,res:ServerResponse,config:Config,id?:string) {
  res.setHeader('X-Robots-Tag','noindex, nofollow')
  const site=req.headers['sec-fetch-site']
  if((site!==undefined && site!=='same-origin') ||
      (config.origin && (req.method!=='GET'||req.headers.origin!==undefined) && req.headers.origin!==config.origin)) {
    return json(res,403,{message:'请从本站操作。'})
  }
  const store=config.shares!
  const authorization=req.headers.authorization
  const token=/^Bearer ([\w-]+)$/i.exec(authorization??'')?.[1]??''
  if(req.method==='GET' && id) {
    const release=authorization===undefined ? undefined : accessLimits.reserve(client(req,config))
    if(release===null) return json(res,429,{message:'访问码验证过于频繁，请稍后再试。'})
    try {
      const snapshot=await store.view(id,Date.now(),token)
      if(!snapshot) return json(res,404,{message:'分享链接不存在、已撤销或已过期。'})
      return json(res,200,snapshot)
    } catch (e) {
      if(e instanceof AccessCodeRequired) return json(res,401,{message:'需要有效的访问码。'})
      throw e
    } finally {release?.()}
  }
  if(req.method==='DELETE' && id) {
    const removed=await store.revoke(id,token)
    return removed ? json(res,200,{ok:true}) : json(res,403,{message:'只有创建者可以撤销此分享。'})
  }
  if(req.method!=='POST' || id) return json(res,405,{message:'不支持的操作。'})
  if(req.headers['content-type']?.split(';')[0]!=='application/json') return json(res,415,{message:'需要 JSON 请求。'})
  const release=publishLimits.reserve(client(req,config))
  if(!release) return json(res,429,{message:'分享次数已达上限，请稍后重试。'})
  try {
    const created=await store.create(await body(req,res).catch(()=>null))
    if(!created) return json(res,400,{message:'文件未通过校验或分享空间已满。'})
    return json(res,201,created)
  } finally {release()}
}

function subscribe(res:ServerResponse,stream:RunStream,cursor:number) {
  const status=stream.attach(res,cursor)
  if(status!==200) json(res,status,{message:status===416?'进度位置无效。':'连接过多，请稍后重试。'})
}

function generationLimit(res:ServerResponse,denial:Denial) {
  if(!('retryAfter' in denial)) {
    const message=denial.reason==='client'?'你已有生成任务正在进行，请等任务结束后重试。':'当前生成任务较多，请稍后重试。'
    return json(res,429,{message})
  }
  const {reason,retryAfter:seconds}=denial
  const quota={minute:'本分钟生成次数',hour:'本小时生成次数',day:'全站 24 小时生成额度'}[reason]
  const wait=seconds<60 ? seconds+' 秒' : seconds<3600 ? Math.ceil(seconds/60)+' 分钟' : Math.round(seconds/360)/10+' 小时'
  res.setHeader('Retry-After',String(seconds))
  return json(res,429,{message:`${quota}已用完，约 ${wait}后可重试。`})
}

async function generate(req:IncomingMessage,res:ServerResponse,config:Config,run:Runner,pool:RunPool,feedback=false) {
  const {origin,providers,limits} = config
  const id = req.headers['x-run-id']
  const discard = req.headers['x-checkpoint-id']
  const method=req.method
  if (method!=='POST' && !(method==='DELETE' && discard) && (!id || (method!=='GET' && method!=='DELETE'))) return json(res,405,{message:'请使用 POST'})
  const site=req.headers['sec-fetch-site']
  if ((site!==undefined && site!=='same-origin') ||
      (origin && (method!=='GET'||req.headers.origin!==undefined) && req.headers.origin!==origin)) {
    return json(res,403,{message:'请从本站提交需求。'})
  }
  if (feedback) {
    const nonce=req.headers['x-probe-id']
    if(method!=='POST' || !validId(id) || !validId(nonce) || req.headers['content-type']!=='application/json') {
      return json(res,400,{ok:false})
    }
    const result=await body(req,res,256).catch(()=>null)
    if(!pool.get(id)?.observe(nonce,result)) return json(res,409,{ok:false})
    return json(res,200,{ok:true})
  }
  if (discard!==undefined) {
    if (method!=='DELETE' || id!==undefined || !validId(discard)) return json(res,400,{message:'断点标识无效。'})
    if (!pool.checkpoints.discard(discard)) return json(res,404,{message:'断点已失效。'})
    return json(res,200,{ok:true})
  }
  if (id!==undefined && !validId(id)) {
    return json(res,400,{message:'生成标识无效。'})
  }
  if (id && method!=='POST') {
    const stream=pool.get(id)
    if(!stream) return json(res,404,{message:'生成记录不存在或已过期。'})
    if(method==='DELETE') {
      stream.stop('aborted')
      return json(res,200,{ok:true})
    }
    const cursor=req.headers['x-run-cursor']??'0'
    if(typeof cursor!=='string'||!/^\d{1,8}$/.test(cursor)) return json(res,400,{message:'进度位置无效。'})
    return subscribe(res,stream,Number(cursor))
  }
  if (req.headers['content-type']?.split(';')[0]!=='application/json') return json(res,415,{message:'需要 JSON 请求。'})
  const input = await readInput(req,res).catch(()=>null)
  if (!input) return json(res,400,{message:'需求或文件无效。请检查文件格式及项目大小。'})
  // Admission is synchronous after the final await: concurrent POST retries
  // with the same capability can reserve only one paid generation.
  if(id) {
    const existing=pool.get(id)
    if(existing) return subscribe(res,existing,0)
  }
  const {providerId,continueFrom,...task}=input
  if (!providers.manifest.providers.length) return json(res,503,{code:'unconfigured',message:'服务端未配置模型密钥。'})
  const connection=providers.resolve(providerId)
  if (!connection) return json(res,400,{message:'所选模型不可用，请刷新后选择其他模型。'})
  if(!connection.vision && task.attachments?.some(a=>a.kind==='image')) {
    return json(res,400,{message:'当前模型不支持图片，请切换模型或移除图片。'})
  }
  const binding=()=>createHash('sha256').update(JSON.stringify([providerId??providers.manifest.defaultProvider,task])).digest('hex')
  const resumePoint=continueFrom && id ? pool.checkpoints.lookup(continueFrom,binding()) : undefined
  if(continueFrom && !resumePoint) {
    return json(res,410,{code:'checkpoint_expired',message:'断点已过期、已使用或请求发生变化。请放弃断点后重新发送。'})
  }
  if(id && pool.full) return json(res,429,{message:'请求繁忙，请稍后再试。'})
  const release = limits.tryReserve(client(req,config))
  if(typeof release!=='function') return generationLimit(res,release)
  // Keep the handle on a rejected quota reservation. No await between
  // lookup, reserve, consumption and registering the new idempotent run.
  if(continueFrom) pool.checkpoints.discard(continueFrom)
  const stream=pool.start(id,config.timeout,release)
  const started = Date.now()
  const stats = {calls:0,input:0,output:0}
  try {
    subscribe(res,stream,0)
    stream.send({type:'status',text:'正在理解需求'})
    stream.signal.throwIfAborted()
    const goal=task.goal
    const probe:GenerationInput['probe']=id && goal?.findings && req.headers['x-preview-probe']==='1'
      ? (files,index)=>stream.preview(files,index,goal.checks[index].steps.length) : undefined
    const result = await run({...task,...connection,...(resumePoint && {resumePoint}),probe,signal:stream.signal},event=>{
      if(event.type==='usage') {
        stats.calls++
        stats.input+=event.input
        stats.output+=event.output
      }
      stream.send(event)
    })
    stream.signal.throwIfAborted()
    stream.send({type:'done',result},true)
  } catch (e) {
    if (id && e instanceof BudgetPaused && !stream.signal.aborted) {
      const checkpoint=pool.checkpoints.save(binding(),e.point)
      if(checkpoint) {
        if(e.repeatedRead) checkpoint.reason='repeated_read'
        stream.send({type:'error',code:'budget',checkpoint,message:'已保留构建断点。继续将占用新的生成额度。'},true)
        return
      }
    }
    // Never echo model bodies, user data or upstream exceptions.
    const reason = e instanceof AgentError ? e : null
    const code = stream.stoppedBy ?? reason?.code ?? 'internal'
    console.warn('Generation failed:',JSON.stringify({code,status:reason?.status,ms:Date.now()-started,...stats}))
    const message = reason?.message ?? '生成服务出现异常，请稍后重试。'
    stream.send({type:'error',code,message},true)
  }
}

const mime:Record<string,string> = {
  html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',mjs:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',
  svg:'image/svg+xml',woff2:'font/woff2',png:'image/png',webp:'image/webp'
}

async function handle(req:IncomingMessage,res:ServerResponse,config:Config,run:Runner,pool:RunPool) {
  const path = req.url?.split('?')[0] ?? ''
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Referrer-Policy','no-referrer')
  res.setHeader('Cross-Origin-Opener-Policy','same-origin')
  res.setHeader('Cross-Origin-Resource-Policy','same-origin')
  res.setHeader('Permissions-Policy',[
    'camera=()', 'microphone=()', 'geolocation=()', 'display-capture=()', 'payment=()', 'usb=()', 'serial=()',
    'clipboard-read=()', 'clipboard-write=(self)',
  ].join(', '))
  // srcdoc inherits these directives; the renderer applies an additional, stricter CSP.
  const pluginOrigin = path==='/' || path==='/index.html' ? ' https://raw.githubusercontent.com' : ''
  res.setHeader('Content-Security-Policy',[
    "default-src 'self'", "connect-src 'self'"+pluginOrigin, "frame-ancestors 'none'", "frame-src 'none'",
    "object-src 'none'", "base-uri 'none'", "form-action 'none'", "worker-src 'self'",
    "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
    "font-src 'self' data:", 'media-src data: blob:',
  ].join('; '))
  if (path==='/api/config') return json(res,200,{...config.providers.manifest,tools:config.tools})
  if (path==='/api/generate') return generate(req,res,config,run,pool)
  if (path==='/api/generate/preview') return generate(req,res,config,run,pool,true)
  const route=/^\/api\/shares(?:\/([\w-]{24}))?$/.exec(path)
  if(route && config.shares) return share(req,res,config,route[1])
  const shared=/^\/s\/[\w-]{24}$/.test(path)
  if(shared) res.setHeader('X-Robots-Tag','noindex, nofollow')
  const file = path==='/'||shared?'/index.html':path
  const plugin = /^\/plugins\/[a-z][a-z0-9-]{1,23}\.json$/.test(file)
  if ((req.method==='GET'||req.method==='HEAD') &&
      (plugin || /^\/(?:index\.html|mark\.svg|assets\/[a-zA-Z0-9._-]+)$/.test(file))) {
    const type = plugin ? 'application/json; charset=utf-8' : mime[file.split('.').pop()!]
    const bytes = type && await readFile('dist'+file).catch(()=>null)
    if (bytes) {
      res.writeHead(200,{'Content-Type':type,
        'Cache-Control':file.startsWith('/assets/')?'public, max-age=31536000, immutable':'no-cache'})
      return res.end(bytes)
    }
  }
  return json(res,404,{message:'Not found'})
}

export function studioServer(config:Config,run:Runner) {
  const pool = new RunPool(config.replay)
  return createServer((req,res)=>{
    handle(req,res,config,run,pool).catch(()=>{
      if (!res.headersSent) json(res,500,{message:'服务端异常，请稍后重试。'})
      else res.end()
    })
  })
}
