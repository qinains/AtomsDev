import {useEffect,useRef,useState} from 'react'
import {commit,type Entry} from './store'
import type {SharedProps,ShareLink,Version} from './contract'
import Shared from './ui/Shared'
import {inferTarget} from '../shared'

export type OwnerLink = ShareLink & { owner:string }
const validCode=(value:unknown):value is string=>typeof value==='string' && /^[\w-]{22}$/.test(value)
export const activeLinks = (project:Entry|null) => (project?.links??[]).filter(link=>link.expiresAt>Date.now())
export function publicName(project:Entry|null,current:Version|null) {
  if (project?.renamed) return project.name
  const title = current?.files['index.html']?.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim()
  return title?.slice(0,80) || '未命名应用'
}
class ShareError extends Error {
  readonly status:number
  constructor(status:number,message:string) {
    super(message)
    this.status=status
  }
}
async function request(path:string,opts:RequestInit={}) {
  const res = await fetch('/api/shares'+path,{...opts,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)})
  if(!res.ok) {
    const data=await res.json().catch(()=>null)
    throw new ShareError(res.status,data?.message||'分享服务不可用，请稍后重试。')
  }
  return res.json()
}
export async function publishVersion(name:string,current:Version,requireCode:boolean):Promise<OwnerLink> {
  const {id,owner,expiresAt,code} = await request('',{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify({name,files:current.files,requireCode:requireCode||undefined})})
  const link={id,owner,expiresAt,url:location.origin+'/s/'+id,versionId:current.id}
  if(!requireCode) return link
  if(!validCode(code)) {
    await revokeLink(link)
    throw Error('未获得有效访问码，已撤销此链接。')
  }
  return {...link,code}
}
export async function revokeLink(link:OwnerLink) {
  await request('/'+link.id,{method:'DELETE',headers:{Authorization:'Bearer '+link.owner}})
}
export function Viewer({id}:{id:string}) {
  const [snapshot,setSnapshot] = useState<SharedProps['snapshot']>(null)
  const [error,setError] = useState<string|null>(null)
  const [challenge,setChallenge]=useState<{busy:boolean;message:string}>()
  const reading=useRef(false)
  const load=async(code?:string)=>{
    if(reading.current) return
    if(code!==undefined && !validCode(code)) {
      setChallenge({busy:false,message:'访问码应为 22 位，仅含英文字母、数字、短横线或下划线。'})
      return
    }
    reading.current=true
    if(code) setChallenge({busy:true,message:''})
    try {
      const data=await request('/'+id,code?{headers:{Authorization:'Bearer '+code}}:undefined)
      setSnapshot(data)
      setChallenge(undefined)
    } catch(e) {
      const status=e instanceof ShareError?e.status:0
      if(status===401) {
        setChallenge({busy:false,message:code?'访问码不正确，请核对后重试。':''})
      } else if(status===429) {
        const message='访问过于频繁，请稍后再试。'
        if(code) setChallenge({busy:false,message})
        else setError(message)
      } else {
        setError(e instanceof ShareError?e.message:'无法加载应用，请刷新后重试。')
      }
    } finally {reading.current=false}
  }
  useEffect(()=>{void load()},[id])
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
  return <Shared {...{id,snapshot,error,remix}} access={challenge && {...challenge,submit:load}} home={()=>location.assign('/')}/>
}
