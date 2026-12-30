import { randomUUID } from 'node:crypto'
import type { BudgetCheckpoint } from '../../shared.js'
import type { BuildPoint } from '../agent/checkpoint.js'

interface Retained {
  binding:string
  point:BuildPoint
  expiresAt:number
  timer:NodeJS.Timeout
}

// Separate from reconnect replay: resuming a budget pause is a new billed
// segment. Store only server-created draft state, not the original request.
export class Checkpoints {
  private readonly entries = new Map<string,Retained>()

  constructor(private readonly ttl=15*60_000, private readonly capacity=16) {}

  save(binding:string,point:BuildPoint):BudgetCheckpoint|undefined {
    if(this.entries.size>=this.capacity) return
    const id=randomUUID()
    const expiresAt=Date.now()+this.ttl
    const timer=setTimeout(()=>this.entries.delete(id),this.ttl)
    timer.unref()
    this.entries.set(id,{binding,point,expiresAt,timer})
    return {id,expiresAt,steps:point.steps}
  }

  lookup(id:string,binding:string) {
    const entry=this.entries.get(id)
    if(entry && entry.expiresAt>Date.now() && entry.binding===binding) return entry.point
  }

  discard(id:string) {
    const entry=this.entries.get(id)
    if(!entry) return false
    clearTimeout(entry.timer)
    return this.entries.delete(id)
  }
}
