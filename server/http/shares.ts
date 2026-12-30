import {mkdir,readFile,readdir,unlink,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import type {Files} from '../../shared.js'
import {validate} from '../agent/validate.js'

const lifetime = 14 * 86400000
const idPattern = /^[A-Za-z0-9_-]{24}$/
interface Stored {
  name:string
  files:Files
  expiresAt:number
  owner:string
}

// Single process. The expiry is part of the filename so cleanup never parses app content.
export class Snapshots {
  private ready?:Promise<void>
  private count = 0
  private expiryById = new Map<string,number>()
  constructor(private directory:string, private capacity=256) {}
  private file(id:string,expiresAt:number) {
    return join(this.directory,id+'.'+expiresAt+'.json')
  }
  private async init() {
    await mkdir(this.directory,{recursive:true,mode:0o700})
    for (const file of await readdir(this.directory)) {
      const match = /^([\w-]{24})\.(\d{13})\.json$/.exec(file)
      if (match) this.expiryById.set(match[1],Number(match[2]))
    }
    this.count=this.expiryById.size
  }
  private start() {
    return this.ready ??= this.init()
  }
  private async remove(id:string,expiresAt:number) {
    await unlink(this.file(id,expiresAt)).catch(e=>{if(e.code!=='ENOENT') throw e})
    if (this.expiryById.delete(id)) this.count--
  }
  async clean(now=Date.now()) {
    await this.start()
    for (const [id,expiry] of this.expiryById) if(expiry<=now) await this.remove(id,expiry)
  }
  async create(input:unknown,now=Date.now()) {
    const {name,files} = (input??{}) as Stored
    if (typeof name!=='string' || !name.trim() || name.length>80 ||
        !files || typeof files!=='object' || Array.isArray(files)) return null
    try {validate(files)} catch {return null}
    await this.clean(now)
    if (this.count>=this.capacity) return null
    const id=randomBytes(18).toString('base64url')
    const owner=randomBytes(32).toString('base64url')
    const expiresAt=now+lifetime
    this.count++
    try {
      await writeFile(this.file(id,expiresAt),JSON.stringify({name:name.trim(),files,expiresAt,owner}),
        {mode:0o600,flag:'wx'})
      this.expiryById.set(id,expiresAt)
      return {id,owner,expiresAt}
    } catch (e) {
      this.count--
      throw e
    }
  }
  private async load(id:string,now:number):Promise<Stored|null> {
    if (!idPattern.test(id)) return null
    await this.start()
    const expiresAt=this.expiryById.get(id)
    if(!expiresAt) return null
    if(expiresAt<=now) {
      await this.remove(id,expiresAt)
      return null
    }
    try {
      return JSON.parse(await readFile(this.file(id,expiresAt),'utf8'))
    } catch {return null}
  }
  async view(id:string,now=Date.now()) {
    const row=await this.load(id,now)
    if(!row) return null
    return {name:row.name,files:row.files,expiresAt:row.expiresAt}
  }
  async revoke(id:string,owner:string) {
    const row=await this.load(id,Date.now())
    if(!row) return true
    if(!owner || row.owner!==owner) return false
    await this.remove(id,row.expiresAt)
    return true
  }
}
