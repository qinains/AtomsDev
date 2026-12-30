import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import App from './ui/App'
import { removeProjectStorage } from './preview'
import { commit, list, sorted, type Entry } from './store'
import { generate, ReconnectTimeout } from './stream'
import {activeLinks,publicName,publishVersion,revokeLink,Viewer} from './share'
import type { AgentEvent, AppProps, Attachment, Version } from './contract'
import {attachmentError} from '../shared/attachments'

const uuid = () => crypto.randomUUID()
const routeId = () => location.hash.slice(1)
const timestamp = (row:Entry) => Math.max(Date.now(),row.updatedAt+1)
const providerKey='atomsdev.provider'
function savedProvider() {
  try {return localStorage.getItem(providerKey) || ''} catch {return ''}
}

function Studio({initial,bootError}:{initial:Entry[];bootError:string|null}) {
  const [projects,setProjects] = useState(initial)
  const [id,setId] = useState(routeId)
  const project = projects.find(p=>p.id===id) ?? null
  const current = project?.versions.find(v=>v.id===project.currentId) ?? null
  const [draft,setDraft] = useState(project?.pending ?? '')
  const [attachments,setAttachments] = useState<Attachment[]>(project?.pendingAttachments??[])
  const [mode,setMode]=useState<AppProps['mode']>(project?.runMode??'build')
  const [target,setTarget]=useState<AppProps['target']>(project?.target??'app')
  const [reviewing,review]=useState(false)
  const [defaultProvider,setDefaultProvider]=useState('')
  const [error,setError] = useState(bootError)
  const [defaultModel,setDefaultModel] = useState('DeepSeek')
  const [providers,setProviders] = useState<AppProps['providers']>([])
  const [selected,setSelected] = useState(savedProvider)
  const [tools,setTools] = useState<AppProps['tools']>([])
  const [run,setRun] = useState<AppProps['run']>(null)
  const busy = useRef<AbortController|null>(null)
  const providerId = (run && project?.runProviderId) || selected
  const model = providers.find(p=>p.id===providerId)?.model ?? defaultModel

  function selectProvider(key:string) {
    if(busy.current || !providers.some(p=>p.id===key)) return
    setSelected(key)
    try {localStorage.setItem(providerKey,key)} catch { /* Session-only preference. */ }
  }

  useEffect(()=>{
    fetch('/api/config').then(r=>r.json()).then(data=>{
      const available:AppProps['providers']=data.providers??[]
      setProviders(available)
      setDefaultProvider(data.defaultProvider??'')
      setSelected(id=>available.some(p=>p.id===id) ? id : data.defaultProvider??'')
      setDefaultModel(data.model)
      setTools(data.tools??[])
    }).catch(()=>{})
  },[])

  function switchTo(next:string) {
    setId(next)
    const row=projects.find(p=>p.id===next)
    review(false)
    setTarget(row?.target??'app')
    setMode(row?.runMode??'build')
    setDraft(row?.pending ?? '')
    setAttachments(row?.pendingAttachments??[])
    setError(null)
  }

  useEffect(()=>{
    document.title = project ? project.name+' · AtomsDev' : 'AtomsDev · AI 应用工作室'
    const back = () => {
      if (busy.current) history.pushState(null,'','#'+id)
      else switchTo(routeId())
    }
    window.addEventListener('popstate',back)
    return ()=>{
      window.removeEventListener('popstate',back)
    }
  },[project,projects,id])

  function navigate(next:string) {
    if (busy.current) return
    history.pushState(null,'',next?'#'+next:'/')
    switchTo(next)
  }

  const failure = (err:unknown) => setError(err instanceof Error ? err.message : '操作未完成，请重试。')

  async function save(next:Entry, old?:Entry) {
    await commit(next.id,old?.updatedAt,next)
    setProjects(rows=>sorted([next,...rows.filter(row=>row.id!==next.id)]))
  }

  async function remove(key:string) {
    const row = projects.find(p=>p.id===key)
    if (!row || busy.current) return
    try {
      await Promise.all(activeLinks(row).map(revokeLink))
      await commit(key,row.updatedAt,null)
      removeProjectStorage(key)
      setProjects(rows=>rows.filter(p=>p.id!==key))
      if (key===id) navigate('')
    } catch (e) {failure(e)}
  }

  function rename(key:string,name:string) {
    const row = projects.find(p=>p.id===key)
    if (!row || !name.trim() || busy.current) return
    void save({...row,renamed:true,name:name.trim().slice(0,80),updatedAt:timestamp(row)},row).catch(failure)
  }

  const shareName=publicName(project,current)
  const links=activeLinks(project)
  const shares=links.map(({owner,...publicInfo})=>publicInfo)
  async function publish() {
    if (!project || !current || busy.current) throw new Error('请等待构建完成。')
    const existing = shares.find(link=>link.versionId===current.id)
    if(existing) return existing
    const link=await publishVersion(shareName,current)
    try {
      await save({...project,links:[link,...links],updatedAt:timestamp(project)},project)
    } catch (e) {
      await revokeLink(link)
      throw e
    }
    const {owner,...info}=link
    return info
  }
  async function revoke(key:string) {
    if (!project || busy.current) throw new Error('请等待构建完成。')
    const link=links.find(item=>item.id===key)
    if(!link) return
    await revokeLink(link)
    await save({...project,links:links.filter(l=>l.id!==key),updatedAt:timestamp(project)},project)
  }

  function append(row:Entry,version:Version) {
    return save({...row,updatedAt:timestamp(row),pending:undefined,pendingAttachments:undefined,
      runId:undefined,runProviderId:undefined,runMode:undefined,proposal:undefined,
      versions:[...row.versions,version],currentId:version.id},row)
  }

  function discardPlan() {
    if(!project?.proposal || busy.current) return
    review(false)
    void save({...project,updatedAt:timestamp(project),proposal:undefined,pendingAttachments:undefined},project).catch(failure)
  }

  function restore(key:string) {
    if (!project || busy.current) return
    const index = project.versions.findIndex(v=>v.id===key)
    if (index===-1 || key===current?.id) return
    const version = project.versions[index]
    setError(null)
    void append(project,{...version,id:uuid(),createdAt:Date.now(),attachmentNames:undefined,prompt:'恢复版本 V'+(index+1),
      reply:'已恢复此版本的文件和工作上下文。之后的版本仍可在历史中查看。',events:[]}).catch(failure)
  }

  // Only resume on opening an existing project. During a new turn the IDB
  // checkpoint is written before the first (and only) generation POST.
  useEffect(()=>{
    if(project?.runId && project.pending && !busy.current) void submit(project.pending,true)
  },[id])

  async function submit(value:string,resume=false,approvedPlan?:string) {
    const prompt = value.trim()
    if (busy.current || !prompt) return
    const intent=approvedPlan?'build':mode
    if(!resume && project?.proposal && intent==='build' && !approvedPlan) return review(true)
    if (!resume && !navigator.onLine) return setError('已离线，请联网后再发送。')
    if (!resume && project?.runId && project.pending===prompt &&
      JSON.stringify(project.pendingAttachments??[])===JSON.stringify(attachments)) resume=true
    if(!resume) {
      const problem=attachmentError(attachments)
      if(problem) return setError(problem)
      if(attachments.some(a=>a.kind==='image') && !providers.find(p=>p.id===selected)?.vision) {
        return setError('当前模型不支持图片，请切换模型或移除图片。')
      }
    }
    if (prompt.length>4000) return setError('请将需求缩短到 4,000 字以内。')
    const controller = new AbortController()
    busy.current = controller
    const base = project ?? {id:uuid(),target,name:Array.from(prompt.replace(/\s+/g,' ')).slice(0,24).join(''),
      updatedAt:0,versions:[],currentId:''}
    const row:Entry = resume && project ? project :
      {...base,pending:prompt,pendingAttachments:attachments.length?attachments:undefined,
        runMode:intent,proposal:approvedPlan,
        runId:uuid(),runProviderId:selected||undefined,updatedAt:timestamp(base)}
    const attachmentNames=row.pendingAttachments?.map(a=>a.name)
    setMode(row.runMode??'build')
    setError(null)
    setRun({prompt,events:[],text:'',attachmentNames})
    setDraft('')
    setAttachments([])
    const events:AgentEvent[] = []
    let persisted=resume
    try {
      if(!resume) await save(row,project??undefined)
      persisted=true
      if (!project) {
        history.pushState(null,'','#'+row.id)
        setId(row.id)
      }
      const result = await generate(prompt,current,controller.signal,event=>{
        if (event.type!=='delta') events.push(event)
        setRun(prev=>prev && (event.type==='delta'
          ? {...prev,text:prev.text+event.text}
          : {...prev,events:[...prev.events,event]}))
      },{id:row.runId!,resume,providerId:row.runProviderId,attachments:row.pendingAttachments,
        mode:row.runMode==='plan'?'plan':undefined,plan:row.proposal,target:row.target==='app'?undefined:row.target})
      controller.signal.throwIfAborted()
      if(row.runMode==='plan') {
        if(!result.proposal) throw Error('未获得可用计划，请重新规划。')
        await save({...row,updatedAt:timestamp(row),proposal:result.proposal,
          runMode:undefined,runId:undefined,runProviderId:undefined},row)
        setMode('build')
        setDraft(prompt)
        setAttachments(row.pendingAttachments??[])
        return
      }
      if(result.proposal) throw Error('未获得可用应用，请重新构建。')
      await append(row,{id:uuid(),createdAt:Date.now(),prompt,events,attachmentNames,...result})
    } catch(e) {
      setDraft(prompt)
      setAttachments(row.pendingAttachments??[])
      if (!controller.signal.aborted) failure(e)
      if(persisted && !(e instanceof ReconnectTimeout)) {
        // Keep retry files on screen, but never restore discarded content on a later visit.
        await save({...row,runId:undefined,runProviderId:undefined,pendingAttachments:undefined,
          updatedAt:timestamp(row)},row).catch(failure)
      }
    } finally {
      busy.current = null
      setRun(null)
    }
  }

  return <App {...{projects,project,current,draft,setDraft,attachments,setAttachments,run,error,model,providers,providerId,selectProvider,
    defaultProvider,mode,setMode,target,setTarget,reviewing,review,discardPlan,
    rename,remove,submit,restore,shares,publish,revoke,shareName,tools}}
    proposal={run?undefined:project?.proposal}
    approvePlan={plan=>{review(false);void submit(draft,false,plan)}}
    open={navigate} home={()=>navigate('')} stop={()=>busy.current?.abort()} dismissError={()=>setError(null)} />
}

const root = createRoot(document.getElementById('root')!)
const shared=location.pathname.match(/^\/s\/([\w-]{24})$/)
if(shared) root.render(<Viewer id={shared[1]}/>)
else list().then(initial=>root.render(<Studio initial={initial} bootError={null}/>))
  .catch(()=>root.render(<Studio initial={[]} bootError="无法读取本地项目，请启用浏览器存储并刷新。"/>))
