import type { AgentEvent } from '../contract'

export function totalUsage(events:AgentEvent[] = []) {
  let input=0, output=0, calls=0
  let cached:number|undefined
  for(const event of events) {
    if(event.type!=='usage') continue
    calls++
    input+=event.input
    output+=event.output
    if(event.cached!=null) cached=(cached??0)+event.cached
  }
  return calls?{calls,input,output,cached}:null
}
