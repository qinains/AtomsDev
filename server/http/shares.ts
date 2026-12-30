import {mkdir,readFile,readdir,unlink,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto'
import type {Files} from '../../shared.js'
import {validate} from '../agent/validate.js'

const lifetime = 14 * 86400000
const idPattern = /^[A-Za-z0-9_-]{24}$/
type SnapshotFile = {expiresAt:number;locked:boolean}
interface Stored {
  name:string
  files:Files
  expiresAt:number
  owner?:string // Prior public snapshots only.
  ownerHash?:string
  codeHash?:string
}

export class AccessCodeRequired extends Error {}

const digest=(token:string)=>createHash('sha256').update(token).digest('hex')
function matches(token:string,hash:string|undefined) {
  return Boolean(token) && typeof hash==='string' && /^[a-f0-9]{64}$/.test(hash) &&
    timingSafeEqual(Buffer.from(digest(token),'hex'),Buffer.from(hash,'hex'))
}

// Single process. The expiry is part of the filename so cleanup never parses app content.
export class Snapshots {
  private ready?:Promise<void>
  private count = 0
  private index = new Map<string,SnapshotFile>()
  constructor(private directory:string, private capacity=256) {}
  private file(id:string,{expiresAt,locked}:SnapshotFile) {
    // Older servers only recognize ID.EXPIRY.json. Keep locked shares invisible on rollback.
    return join(this.directory,id+'.'+expiresAt+(locked?'.locked':'')+'.json')
  }
  private async init() {
    await mkdir(this.directory,{recursive:true,mode:0o700})
    for (const file of await readdir(this.directory)) {
      const match = /^([\w-]{24})\.(\d{13})(\.locked)?\.json$/.exec(file)
      if (match) this.index.set(match[1],{expiresAt:Number(match[2]),locked:Boolean(match[3])})
    }
    this.count=this.index.size
  }
  private start() {
    return this.ready ??= this.init()
  }
  private async remove(id:string,file:SnapshotFile) {
    await unlink(this.file(id,file)).catch(e=>{if(e.code!=='ENOENT') throw e})
    if (this.index.delete(id)) this.count--
  }
  async clean(now=Date.now()) {
    await this.start()
    for (const [id,file] of this.index) if(file.expiresAt<=now) await this.remove(id,file)
  }
  async create(input:unknown,now=Date.now()) {
    const {name,files,requireCode=false} = (input??{}) as Stored & {requireCode?:unknown}
    if (typeof requireCode!=='boolean' || typeof name!=='string' || !name.trim() || name.length>80 ||
        !files || typeof files!=='object' || Array.isArray(files)) return null
    try {validate(files)} catch {return null}
    await this.clean(now)
    if (this.count>=this.capacity) return null
    const id=randomBytes(18).toString('base64url')
    const owner=randomBytes(32).toString('base64url')
    const code=requireCode ? randomBytes(16).toString('base64url') : undefined
    const expiresAt=now+lifetime
    const file={expiresAt,locked:requireCode}
    this.count++
    try {
      const row:Stored={name:name.trim(),files,expiresAt,ownerHash:digest(owner),...(code && {codeHash:digest(code)})}
      await writeFile(this.file(id,file),JSON.stringify(row),
        {mode:0o600,flag:'wx'})
      this.index.set(id,file)
      return {id,owner,expiresAt,...(code && {code})}
    } catch (e) {
      this.count--
      throw e
    }
  }
  private async load(id:string,now:number):Promise<{row:Stored;file:SnapshotFile}|null> {
    if (!idPattern.test(id)) return null
    await this.start()
    const file=this.index.get(id)
    if(!file) return null
    if(file.expiresAt<=now) {
      await this.remove(id,file)
      return null
    }
    try {
      const row=JSON.parse(await readFile(this.file(id,file),'utf8'))
      return row && {row,file}
    } catch {return null}
  }
  async view(id:string,now=Date.now(),code='') {
    const entry=await this.load(id,now)
    if(!entry) return null
    const {row,file}=entry
    if((file.locked || row.codeHash!==undefined) && !matches(code,row.codeHash)) throw new AccessCodeRequired()
    return {name:row.name,files:row.files,expiresAt:file.expiresAt}
  }
  async revoke(id:string,owner:string) {
    const entry=await this.load(id,Date.now())
    if(!entry) return true
    const {row,file}=entry
    const hash=row.ownerHash ?? (!file.locked && row.owner ? digest(row.owner) : undefined)
    if(!matches(owner,hash)) return false
    await this.remove(id,file)
    return true
  }
}
