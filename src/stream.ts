import type { AgentEvent, AgentResult } from '../shared'
import type { Version } from './contract'

type Packet = AgentEvent | {type:'done'; result:AgentResult} | {type:'error'; message:string}

export async function generate(prompt:string, base:Version|null, signal:AbortSignal, notify:(e:AgentEvent)=>void) {
  const response = await fetch('/api/generate',{
    method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({prompt,files:base?.files??{},state:base?.state}),signal,
  })
  if (!response.ok || !response.body) {
    const data = await response.json().catch(()=>({}))
    throw new Error(data.message || '生成服务暂时不可用，请稍后重试。')
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  try {
    while(true) {
      const {done,value} = await reader.read()
      if (done) throw new Error('生成连接中断，原版本未改动，请重新发送。')
      buffer += value
      let end
      while ((end=buffer.indexOf('\n'))!==-1) {
        const line = buffer.slice(0,end)
        buffer = buffer.slice(end+1)
        if (!line.trim()) continue
        const packet:Packet = JSON.parse(line)
        if (packet.type==='error') throw new Error(packet.message)
        if (packet.type==='done') return packet.result
        notify(packet)
      }
    }
  } finally {
    await reader.cancel().catch(()=>{})
  }
}
