import {createHash} from 'node:crypto'
import {existsSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs'
import {dirname} from 'node:path'
import {isIPv6} from 'node:net'

type Limits = { hourly:number; daily:number; concurrent:number; perClient?:number; minute?:number; file?:string }
type Hit = { at:number; key:string }
type Window = 'minute'|'hour'|'day'
export type Denial = {reason:'client'|'concurrent'} | {reason:Window;retryAfter:number}

function clientKey(client:string) {
  let group=client
  if(isIPv6(client)) {
    const [left,right]=client.split('::')
    const words=(s:string)=>s?s.split(':'):[]
    const head=words(left), tail=words(right)
    const expanded=[...head,...Array(8-head.length-tail.length).fill('0'),...tail]
    group=expanded.slice(0,4).map(n=>Number.parseInt(n,16).toString(16)).join(':')
  }
  return createHash('sha256').update(group).digest('hex')
}

// One process, at most "daily" entries. Commit the reservation before starting paid work.
// Fail closed on corrupt state or a failed write; no prompt, project or raw IP in the ledger.
export class RunLimits {
  private active = 0
  private inUse = new Map<string,number>()
  private hits: Hit[] = []

  constructor(private limits:Limits) {
    const file=limits.file
    if(!file) return
    mkdirSync(dirname(file),{recursive:true,mode:0o700})
    if(existsSync(file)) {
      const rows=JSON.parse(readFileSync(file,'utf8'))
      if (!Array.isArray(rows) || !rows.every(h=>Number.isSafeInteger(h?.at) && /^[a-f0-9]{64}$/.test(h.key))) {
        throw Error('Invalid quota ledger')
      }
      this.hits=rows
    }
  }

  reserve(client:string, now=Date.now()) {
    const result=this.tryReserve(client,now)
    return typeof result==='function' ? result : null
  }

  tryReserve(client:string, now=Date.now()): (()=>void) | Denial {
    const {hourly,daily,concurrent,minute=hourly,perClient=concurrent,file}=this.limits
    const key=clientKey(client)
    const inUse=this.inUse.get(key)??0
    const recent=this.hits.filter(h=>now-h.at<86400000)
    const hour=recent.filter(h=>h.key===key && now-h.at<3600000)
    const lastMinute=hour.filter(h=>now-h.at<60000)
    // All full windows must clear. A restored ledger can exceed a newly lowered cap.
    let wait=0, reason:Window='day'
    for(const [name,rows,cap,width] of [
      ['day',recent,daily,86400000],['hour',hour,hourly,3600000],['minute',lastMinute,minute,60000],
    ] as const) {
      if(rows.length<cap) continue
      const expiry=rows.sort((a,b)=>a.at-b.at)[rows.length-cap].at+width
      if(expiry-now>wait) {wait=expiry-now;reason=name}
    }
    if(wait) return {reason,retryAfter:Math.ceil(wait/1000)}
    if(inUse>=perClient) return {reason:'client'}
    if(this.active>=concurrent) return {reason:'concurrent'}
    recent.push({at:now,key})
    if(file) {
      writeFileSync(file+'.tmp',JSON.stringify(recent),{mode:0o600})
      renameSync(file+'.tmp',file)
    }
    this.hits=recent
    this.active++
    this.inUse.set(key,inUse+1)
    let released = false
    return () => {
      if(released) return
      released = true
      this.active--
      const left=(this.inUse.get(key)??1)-1
      if(left) this.inUse.set(key,left)
      else this.inUse.delete(key)
    }
  }
}
