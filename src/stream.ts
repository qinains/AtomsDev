import type { AgentEvent, AgentInput, AgentResult, Attachment, BudgetCheckpoint, Target, Mode } from '../shared'
import type { Version } from './contract'
import type { Observation, ProbePacket } from '../shared/probe'

type Packet = AgentEvent | ProbePacket | {type:'done'; result:AgentResult} |
  {type:'error'; message:string; code?:string; checkpoint?:BudgetCheckpoint}
const endpoint='/api/generate'
class TerminalError extends Error {}
export class BudgetPaused extends TerminalError {
  readonly checkpoint:BudgetCheckpoint
  constructor(message:string,checkpoint:BudgetCheckpoint) {
    super(message)
    this.checkpoint=checkpoint
  }
}
export class CheckpointExpired extends TerminalError {}
export class RateLimited extends TerminalError {}
export class ReconnectTimeout extends Error {}

export function releaseCheckpoint(id:string) {
  void fetch(endpoint,{method:'DELETE',headers:{'X-Checkpoint-Id':id},keepalive:true}).catch(()=>{})
}

function delay(ms:number,signal:AbortSignal) {
  signal.throwIfAborted()
  return new Promise<void>((resolve,reject)=>{
    const finish=()=>{
      clearTimeout(timer)
      window.removeEventListener('online',finish)
      signal.removeEventListener('abort',finish)
      if(signal.aborted) reject(signal.reason)
      else resolve()
    }
    const timer=setTimeout(finish,ms)
    window.addEventListener('online',finish,{once:true})
    signal.addEventListener('abort',finish,{once:true})
  })
}

interface RunOptions {
  id:string; resume:boolean; providerId?:string; attachments?:Attachment[]
  continueFrom?:string
  intent?:AgentInput['intent']
  mode?:Mode; target?:Target; plan?:string; goal?:AgentInput['goal']
}

async function answerProbe(packet:ProbePacket, goal:AgentInput['goal'], id:string, signal:AbortSignal) {
  const {index,files,nonce}=packet
  if(!Number.isInteger(index) || goal?.findings?.[index]?.status!=='fail') return
  let observation:Observation={outcome:'unavailable',completed:0}
  try {
    const {probeDraft}=await import('./preview/goal')
    const deadline=AbortSignal.any([signal,AbortSignal.timeout(12000)])
    observation=await probeDraft(files,goal.checks[index],deadline)
  } catch {
    signal.throwIfAborted()
  }
  await fetch(endpoint+'/preview',{method:'POST',signal,
    headers:{'X-Run-Id':id,'X-Probe-Id':nonce,'content-type':'application/json'},
    body:JSON.stringify(observation)})
}

export async function generate(prompt:string, base:Pick<Version,'files'|'state'>|null, signal:AbortSignal,
  notify:(e:AgentEvent)=>void, {id,resume,...options}:RunOptions):Promise<AgentResult> {
  const identity={'X-Run-Id':id}
  const cancel=()=>{
    void fetch(endpoint,{method:'DELETE',headers:identity,keepalive:true}).catch(()=>{})
  }
  signal.throwIfAborted()
  signal.addEventListener('abort',cancel,{once:true})
  let cursor=0
  let lostAt=0
  let failures=0
  let first=!resume
  if(resume) notify({type:'status',text:'正在接回原任务'})
  try {
    while(true) {
      signal.throwIfAborted()
      if(!navigator.onLine) {
        notify({type:'status',text:'已离线，正在等待网络恢复'})
        while(!navigator.onLine) await delay(60000,signal)
        // Even after the grace period, the task could have finished before
        // disconnection. Ask for the same ID; never silently start a new one.
        failures=1
        lostAt=0
      }
      if(failures) {
        lostAt ||= Date.now()
        const left=55000-(Date.now()-lostAt)
        if(left<=0) throw new ReconnectTimeout('连接未恢复。请联网后刷新页面尝试接回原任务。')
        notify({type:'status',text:'连接中断，正在接回原任务（第 '+failures+' 次）'})
        await delay(Math.min(left,4000,300*2**(failures-1)),signal)
        if(!navigator.onLine) continue
      }
      const transport=new AbortController()
      const disconnect=()=>transport.abort()
      const connection=AbortSignal.any([signal,transport.signal])
      window.addEventListener('offline',disconnect)
      let timer=setTimeout(disconnect,30000)
      // Never replay the paid POST, even when its initial response is lost.
      const request:RequestInit=first ? {
        method:'POST',headers:{...identity,'content-type':'application/json',...(options.goal?.findings && {'X-Preview-Probe':'1'})},
        body:JSON.stringify({prompt,files:base?.files??{},state:base?.state,...options})
      } : {method:'GET',headers:{...identity,'X-Run-Cursor':String(cursor)},cache:'no-store'}
      const reconnect=!first
      first=false
      try {
        const response=await fetch(endpoint,{...request,signal:connection})
        if(!response.ok || !response.body) {
          const data=await response.json().catch(()=>({}))
          if(response.status===410 && data?.code==='checkpoint_expired') throw new CheckpointExpired('断点已失效。')
          if(response.status===429) throw new RateLimited(data?.message||'生成额度不足，请稍后重试。')
          if(response.status>=502 && data?.code!=='unconfigured') throw Error('gateway')
          if(reconnect && response.status===404) {
            throw new TerminalError('生成连接中断，原任务已失效。需求已保留，可手动重试。')
          }
          throw new TerminalError(data?.message||'生成服务暂时不可用，请稍后重试。')
        }
        const reader=response.body.pipeThrough(new TextDecoderStream()).getReader()
        let buffer=''
        try {
          while(true) {
            const {done,value}=await reader.read()
            if(done) throw Error('interrupted')
            clearTimeout(timer)
            timer=setTimeout(disconnect,30000)
            buffer+=value
            let end
            while((end=buffer.indexOf('\n'))!==-1) {
              const line=buffer.slice(0,end)
              buffer=buffer.slice(end+1)
              if(!line.trim()) continue
              const packet:Packet=JSON.parse(line)
              if(packet.type==='error') {
                const {checkpoint,code,message}=packet
                if(code==='budget' && checkpoint && typeof checkpoint.id==='string' && checkpoint.id &&
                    Number.isSafeInteger(checkpoint.steps) && checkpoint.steps>=0 &&
                    Number.isSafeInteger(checkpoint.expiresAt) && Number.isFinite(new Date(checkpoint.expiresAt).getTime())) {
                  throw new BudgetPaused(message,checkpoint)
                }
                if(code==='checkpoint_expired') throw new CheckpointExpired(message)
                throw new TerminalError(message)
              }
              if(packet.type==='done') return packet.result
              if(packet.type==='probe') {
                await answerProbe(packet,options.goal,id,connection)
                cursor++
                continue
              }
              cursor++
              failures=0
              lostAt=0
              notify(packet)
            }
          }
        } finally {
          void reader.cancel().catch(()=>{})
        }
      } catch(e) {
        signal.throwIfAborted()
        if(e instanceof TerminalError) throw e
        failures++
      } finally {
        clearTimeout(timer)
        window.removeEventListener('offline',disconnect)
      }
    }
  } finally {
    signal.removeEventListener('abort',cancel)
  }
}
