import {createServer,type IncomingMessage,type ServerResponse} from 'node:http'
import {readFile} from 'node:fs/promises'
import type {AgentEvent,AgentInput,AgentResult} from '../../shared.js'
import {checkSize} from '../agent/validate.js'
import {AgentError} from '../agent/errors.js'
import {RunLimits} from './limits.js'
import type {Snapshots} from './shares.js'

type Runner = (input:AgentInput, emit:(e:AgentEvent)=>void)=>Promise<AgentResult>
type Config = Pick<AgentInput,'apiKey'|'model'|'baseURL'> & {
  origin?:string; trustProxy:boolean; timeout:number; limits:RunLimits
  shares?:Snapshots; tools?:import('../../shared.js').ToolInfo[]
}

function json(res:ServerResponse,status:number,object:unknown) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
  res.end(JSON.stringify(object))
}

const maxBytes = 512*1024
async function body(req:IncomingMessage) {
  if (Number(req.headers['content-length'])>maxBytes) return null
  let size = 0
  const parts:Buffer[] = []
  for await (const part of req) {
    size += part.length
    if (size>maxBytes) return null
    parts.push(part)
  }
  return JSON.parse(Buffer.concat(parts).toString())
}
async function readInput(req:IncomingMessage) {
  const {prompt,files={},state} = await body(req)
  if (typeof prompt!=='string' || !prompt.trim() || prompt.length>4000 ||
    !files || typeof files!=='object' || Array.isArray(files)) return null
  checkSize(files)
  return {prompt:prompt.trim(),files,state}
}

function client(req:IncomingMessage,config:Config) {
  const forwarded = req.headers['x-real-ip']
  return (config.trustProxy && typeof forwarded==='string' ? forwarded : req.socket.remoteAddress) || 'unknown'
}

const publishLimits = new RunLimits({concurrent:4,daily:100,hourly:12})
async function share(req:IncomingMessage,res:ServerResponse,config:Config,id?:string) {
  const store=config.shares!
  if(req.method==='GET' && id) {
    const snapshot=await store.view(id)
    if(!snapshot) return json(res,404,{message:'分享链接不存在、已撤销或已过期。'})
    return json(res,200,snapshot)
  }
  if(config.origin && req.headers.origin!==config.origin) return json(res,403,{message:'请从本站操作。'})
  if(req.method==='DELETE' && id) {
    const removed=await store.revoke(id,req.headers.authorization?.replace(/^Bearer /,'') ?? '')
    return removed ? json(res,200,{ok:true}) : json(res,403,{message:'只有创建者可以撤销此分享。'})
  }
  if(req.method!=='POST' || id) return json(res,405,{message:'不支持的操作。'})
  if(req.headers['content-type']?.split(';')[0]!=='application/json') return json(res,415,{message:'需要 JSON 请求。'})
  const release=publishLimits.reserve(client(req,config))
  if(!release) return json(res,429,{message:'分享次数已达上限，请稍后重试。'})
  try {
    const created=await store.create(await body(req).catch(()=>null))
    if(!created) return json(res,400,{message:'文件未通过校验或分享空间已满。'})
    return json(res,201,created)
  } finally {release()}
}

async function generate(req:IncomingMessage,res:ServerResponse,config:Config,run:Runner) {
  const {origin,apiKey,model,baseURL,limits} = config
  if (req.method!=='POST') return json(res,405,{message:'请使用 POST'})
  if (origin && req.headers.origin!==origin) return json(res,403,{message:'请从本站提交需求。'})
  if (req.headers['content-type']?.split(';')[0]!=='application/json') return json(res,415,{message:'需要 JSON 请求。'})
  if (!apiKey) return json(res,503,{message:'服务端未配置模型密钥。'})
  const input = await readInput(req).catch(()=>null)
  if (!input) return json(res,400,{message:'需求或文件无效。请检查文件格式及项目大小。'})
  const release = limits.reserve(client(req,config))
  if (!release) return json(res,429,{message:'请求繁忙或已达到体验额度，请稍后再试。'})
  const controller = new AbortController()
  const send = (packet:unknown) => {
    if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(packet)+'\n')
  }
  let timedOut = false
  const started = Date.now()
  const stats = {calls:0,input:0,output:0}
  const deadline = setTimeout(()=>{
    timedOut=true
    controller.abort()
  },config.timeout)
  const pulse = setInterval(()=>{if (!res.destroyed) res.write('\n')},12000)
  try {
    res.on('close',()=>controller.abort())
    res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8',
      'X-Accel-Buffering':'no','Cache-Control':'no-store, no-transform'})
    send({type:'status',text:'正在理解需求'})
    const result = await run({...input,apiKey,baseURL,model,signal:controller.signal},event=>{
      if(event.type==='usage') {
        stats.calls++
        stats.input+=event.input
        stats.output+=event.output
      }
      send(event)
    })
    controller.signal.throwIfAborted()
    send({type:'done',result})
  } catch (e) {
    // Never echo model bodies, user data or upstream exceptions.
    const reason = e instanceof AgentError ? e : null
    const code = timedOut ? 'timeout' : controller.signal.aborted ? 'aborted' : reason?.code ?? 'internal'
    console.warn('Generation failed:',JSON.stringify({code,status:reason?.status,ms:Date.now()-started,...stats}))
    const message = timedOut ? '生成超时，请重试。可以先完成主要功能，再分步添加细节。'
      : reason?.message ?? '生成服务出现异常，请稍后重试。'
    send({type:'error',code,message})
  } finally {
    clearInterval(pulse)
    clearTimeout(deadline)
    release()
    res.end()
  }
}

const mime:Record<string,string> = {
  html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',
  svg:'image/svg+xml',woff2:'font/woff2',png:'image/png',webp:'image/webp'
}

async function handle(req:IncomingMessage,res:ServerResponse,config:Config,run:Runner) {
  const path = req.url?.split('?')[0] ?? ''
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Referrer-Policy','no-referrer')
  res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()')
  // srcdoc inherits these directives; the renderer applies an additional, stricter CSP.
  res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src data: blob:")
  if (path==='/api/config') return json(res,200,{model:config.model,tools:config.tools})
  if (path==='/api/generate') return generate(req,res,config,run)
  const route=/^\/api\/shares(?:\/([\w-]{24}))?$/.exec(path)
  if(route && config.shares) return share(req,res,config,route[1])
  const shared=/^\/s\/[\w-]{24}$/.test(path)
  if(shared) res.setHeader('X-Robots-Tag','noindex, nofollow')
  const file = path==='/'||shared?'/index.html':path
  if ((req.method==='GET'||req.method==='HEAD') &&
      /^\/(?:index\.html|mark\.svg|assets\/[a-zA-Z0-9._-]+)$/.test(file)) {
    const type = mime[file.split('.').pop()!]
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
  return createServer((req,res)=>{
    handle(req,res,config,run).catch(()=>{
      if (!res.headersSent) json(res,500,{message:'服务端异常，请稍后重试。'})
      else res.end()
    })
  })
}
