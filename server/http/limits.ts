import {createHash} from 'node:crypto'
import {existsSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs'
import {dirname} from 'node:path'
import {isIPv6} from 'node:net'

type Limits = { hourly:number; daily:number; concurrent:number; perClient?:number; minute?:number; file?:string }
type Hit = { at:number; key:string }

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
    const {hourly,daily,concurrent,minute=hourly,perClient=concurrent,file}=this.limits
    const key=clientKey(client)
    const inUse=this.inUse.get(key)??0
    if(this.active>=concurrent || inUse>=perClient) return null
    const recent=this.hits.filter(h=>now-h.at<86400000)
    const hour=recent.filter(h=>h.key===key && now-h.at<3600000)
    if(recent.length>=daily || hour.length>=hourly || hour.filter(h=>now-h.at<60000).length>=minute) return null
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
