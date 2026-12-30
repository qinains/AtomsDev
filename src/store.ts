import type {Attachment,PausedBuild,Project,Version} from './contract'
import type {OwnerLink} from './share'
import type {AgentEvent,Mode,Target} from '../shared'
import type {GoalDraft} from './goal/run'

export type Entry = Project & {
  pending?:string; pendingAttachments?:Attachment[]; runId?:string; runProviderId?:string
  runMode?:Mode; proposal?:string; target?:Target
  budget?:PausedBuild
  pendingReview?:Version
  goalJob?:GoalDraft & {events:AgentEvent[];paused?:boolean}
  links?:OwnerLink[]; renamed?:boolean
}

function dbOpen() {
  return new Promise<IDBDatabase>((resolve,reject)=>{
    const req = indexedDB.open('atomsdev.studio',1)
    req.onupgradeneeded = () => req.result.createObjectStore('projects',{keyPath:'id'})
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export const sorted = (rows:Entry[]) => rows.sort((a,b)=>b.updatedAt-a.updatedAt)

export async function list() {
  const db = await dbOpen()
  return new Promise<Entry[]>((resolve,reject)=>{
    const get = db.transaction('projects').objectStore('projects').getAll()
    get.onsuccess = () => resolve(sorted(get.result))
    get.onerror = () => reject(get.error)
    db.close()
  })
}

// Compare and commit inside a single transaction: never overwrite a later edit in another tab.
export async function commit(id:string, previous:number | undefined, next:Entry | null) {
  const db = await dbOpen()
  return new Promise<void>((resolve,reject)=>{
    const tx = db.transaction('projects','readwrite')
    const rows = tx.objectStore('projects')
    const read = rows.get(id)
    let conflict = false
    read.onsuccess = () => {
      if (read.result?.updatedAt !== previous) {
        conflict = true
        tx.abort()
      } else if (next) rows.put(next)
      else rows.delete(id)
    }
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(new Error(conflict
      ? '项目已在另一个标签页更新，请刷新页面后再试。'
      : '无法保存到浏览器，请检查存储空间和网站权限。'))
    db.close()
  })
}
