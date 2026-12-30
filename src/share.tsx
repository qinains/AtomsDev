import {useEffect,useState} from 'react'
import {commit,type Entry} from './store'
import type {SharedProps,ShareLink,Version} from './contract'
import Shared from './ui/Shared'
import {inferTarget} from '../shared'

export type OwnerLink = ShareLink & { owner:string }
export const activeLinks = (project:Entry|null) => (project?.links??[]).filter(link=>link.expiresAt>Date.now())
export function publicName(project:Entry|null,current:Version|null) {
  if (project?.renamed) return project.name
  const title = current?.files['index.html']?.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim()
  return title?.slice(0,80) || '未命名应用'
}
async function request(path:string,opts:RequestInit={}) {
  const res = await fetch('/api/shares'+path,{...opts,signal:AbortSignal.timeout(15000)})
  const data = await res.json()
  if(!res.ok) throw new Error(data.message||'分享服务不可用，请稍后重试。')
  return data
}
export async function publishVersion(name:string,current:Version):Promise<OwnerLink> {
  const {id,owner,expiresAt} = await request('',{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify({name,files:current.files})})
  return {id,owner,expiresAt,url:location.origin+'/s/'+id,versionId:current.id}
}
export async function revokeLink(link:OwnerLink) {
  await request('/'+link.id,{method:'DELETE',headers:{Authorization:'Bearer '+link.owner}})
}
export function Viewer({id}:{id:string}) {
  const [snapshot,setSnapshot] = useState<SharedProps['snapshot']>(null)
  const [error,setError] = useState<string|null>(null)
  useEffect(()=>{
    request('/'+id).then(setSnapshot).catch(e=>setError(e.message))
  },[id])
  const remix = async()=>{
    if(!snapshot) return
    const projectId=crypto.randomUUID()
    const versionId=crypto.randomUUID()
    const createdAt=Date.now()
    const version:Version={id:versionId,files:snapshot.files,createdAt,state:null,
      prompt:'从分享创建副本',reply:'已复制应用代码，可以继续描述你想要的修改。',events:[]}
    await commit(projectId,undefined,{id:projectId,name:(snapshot.name+' · 副本').slice(0,80),
      target:inferTarget(snapshot.files),
      updatedAt:createdAt,versions:[version],currentId:versionId})
    location.assign('/#'+projectId)
  }
  return <Shared {...{id,snapshot,error,remix}} home={()=>location.assign('/')}/>
}
