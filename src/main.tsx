import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import App from './ui/App'
import { removeProjectStorage } from './preview'
import { commit, list, sorted, type Entry } from './store'
import { BudgetPaused, CheckpointExpired, generate, RateLimited, ReconnectTimeout, releaseCheckpoint } from './stream'
import {activeLinks,publicName,publishVersion,revokeLink,Viewer} from './share'
import type { AgentEvent, AppProps, Attachment, Version } from './contract'
import { traceChecks } from '../shared/trace'
import type { GoalProgress } from '../shared'
import {attachmentError} from '../shared/attachments'
import {newGoal,runGoal,toggleConfirmation} from './goal/run'
import {approvedGoal,goalCommand} from './goal/command'
import {baseline,review as replayChecks} from './goal/regression'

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
  const providerId = ((run || project?.goalJob || project?.budget) && project?.runProviderId) || selected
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
      if(row.budget) releaseCheckpoint(row.budget.id)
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
  async function publish(requireCode=false) {
    if (!project || !current || busy.current) throw new Error('请等待构建完成。')
    const existing = shares.find(link=>link.versionId===current.id)
    if(existing) return existing
    const link=await publishVersion(shareName,current,requireCode)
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
      runId:undefined,runProviderId:undefined,runMode:undefined,proposal:undefined,goalJob:undefined,budget:undefined,pendingReview:undefined,
      versions:[...row.versions,version],currentId:version.id},row)
  }

  function discardPlan() {
    if(!project?.proposal || project.budget || busy.current) return
    review(false)
    void save({...project,updatedAt:timestamp(project),proposal:undefined,pendingAttachments:undefined},project).catch(failure)
  }

  function resumeBudget() {
    if(!project?.budget || !project.pending || !navigator.onLine || busy.current) return
    if(!project.runId && (project.budget.invalid || project.budget.expiresAt<=Date.now())) {
      return setError('断点已失效，请放弃断点后从头重试。')
    }
    void submit(project.pending,true)
  }

  async function discardBudget() {
    if(!project?.budget || busy.current) return
    busy.current=new AbortController()
    try {
      await save({...project,updatedAt:timestamp(project),budget:undefined,goalJob:undefined,proposal:undefined,
        runId:undefined,runMode:undefined,runProviderId:undefined,pending:undefined,pendingAttachments:undefined},project)
      releaseCheckpoint(project.budget.id)
      setDraft(project.pending??'')
      setAttachments(project.pendingAttachments??[])
      setMode(project.goalJob?'goal':'build')
      setError(null)
      requestAnimationFrame(()=>document.getElementById('idea')?.focus())
    } catch(e) {failure(e)}
    finally {busy.current=null}
  }

  async function discardGoal(action?:'edit'|'original') {
    if(!project?.goalJob?.paused || project.budget || busy.current) return
    const text=action==='edit'?project.goalJob.suggestion:project.pending
    try {
      await save({...project,updatedAt:timestamp(project),goalJob:undefined,runId:undefined,
        pending:undefined,runMode:action?'goal':undefined,runProviderId:undefined,pendingAttachments:undefined},project)
      setDraft(text??'')
      setMode(action?'goal':'build')
      setError(null)
      requestAnimationFrame(()=>document.getElementById('idea')?.focus())
    } catch(e) {failure(e)}
  }

  function resumeGoal() {
    if(!project?.goalJob?.paused || project.budget || !project.pending || !navigator.onLine) return
    const {suggestion}=project.goalJob
    void submit(suggestion?approvedGoal(project.pending,suggestion):project.pending,true)
  }

  function confirmGoal(versionId:string,index:number) {
    if(!project || project.budget || project.goalJob || busy.current || current?.id!==versionId || !current.goal) return
    const goal=toggleConfirmation(current.goal,index)
    if(goal===current.goal) return
    const versions=project.versions.map(v=>v.id===versionId?{...v,goal}:v)
    void save({...project,versions,updatedAt:timestamp(project)},project).catch(failure)
  }

  function watchChecks(versionId:string,watch:number[]) {
    if(!project || project.budget || project.goalJob || project.runId || busy.current || current?.id!==versionId) return
    const versions=project.versions.map(v=>v.id===versionId?{...v,watch}:v)
    void save({...project,versions,updatedAt:timestamp(project)},project).catch(failure)
  }

  function restore(key:string) {
    if (!project || busy.current || project.goalJob || project.budget) return
    if (project.proposal) return setError('请先确认构建或放弃计划，再恢复版本。')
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
    if(project?.pending && !busy.current && !project.goalJob?.paused &&
       (project.runId || project.pendingReview || project.goalJob?.progress.phase==='checking')) void submit(project.pending,true)
  },[id])

  async function submit(value:string,resume=false,approvedPlan?:string) {
    if (busy.current || !value.trim()) return
    if(!resume && project?.budget) return setError('请先从断点继续或放弃断点。')
    const command=resume || approvedPlan ? null : goalCommand(value)
    if(command!==null && project?.proposal) return setError('请先确认构建或放弃计划，再使用目标模式。')
    if(command==='') {
      setMode('goal')
      setDraft('')
      setError(null)
      document.getElementById('idea')?.focus()
      return
    }
    const prompt=command??value.trim()
    const intent=command!==null?'goal':approvedPlan?'build':mode
    if(!resume && project?.goalJob) return setError('请先继续或放弃当前目标。')
    if(!resume && project?.proposal && intent!=='plan' && !approvedPlan) return review(true)
    if (!resume && !navigator.onLine) return setError('已离线，请联网后再发送。')
    if (!resume && project?.runId && project.pending===prompt && project.runMode===intent &&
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
    let row:Entry = resume && project ? project :
      {...base,pending:prompt,pendingAttachments:attachments.length?attachments:undefined,
        runMode:intent,proposal:approvedPlan,
        goalJob:intent==='goal'?{...newGoal(),events:[]}:undefined,
        runId:uuid(),runProviderId:selected||undefined,updatedAt:timestamp(base)}
    const attachmentNames=row.pendingAttachments?.map(a=>a.name)
    const events:AgentEvent[] = [...(row.budget?.events??row.goalJob?.events??[])]
    let reconnect=resume && !!row.runId
    setMode(row.runMode??'build')
    setError(null)
    setRun({prompt,events:[...events],text:'',attachmentNames,goal:row.goalJob?.progress})
    setDraft('')
    setAttachments([])
    let persisted=resume
    const notify=(event:AgentEvent)=>{
      if(event.type!=='delta') events.push(event)
      setRun(prev=>prev && (event.type==='delta'
        ? {...prev,text:prev.text+event.text}
        : {...prev,events:[...prev.events,event]}))
    }
    const replace=async(next:Entry)=>{
      const saved={...next,updatedAt:timestamp(row)}
      await save(saved,row)
      row=saved
    }
    async function deliver(version:Version) {
      const items=row.pendingReview?.regression?.items??(current?baseline(current,row.versions.length):[])
      if(!items.length) return append(row,version)
      // Checkpoint the actual output, not the paid run ID. Reloads and
      // interrupted checks must never submit another generation.
      if(!row.pendingReview) await replace({...row,pendingReview:{...version,regression:{items}},
        runId:undefined,budget:undefined,goalJob:undefined,proposal:undefined})
      setRun({prompt,events:version.events,attachmentNames,text:'正在复验 '+items.length+' 项历史功能，仅在本地运行…'})
      const reviewedEvents=[...version.events]
      const regression=await replayChecks(version,items,controller.signal,(...args)=>
        traceChecks('regression',1,span=>reviewedEvents.push(span),async()=>{
          const {verifyGoal}=await import('./preview/goal')
          return verifyGoal(...args)
        }))
      await append(row,{...version,events:reviewedEvents,regression})
    }
    try {
      if(!resume) await save(row,project??undefined)
      persisted=true
      if (!project) {
        history.pushState(null,'','#'+row.id)
        setId(row.id)
      }
      if(row.pendingReview) {
        await deliver(row.pendingReview)
        setMode('build')
        return
      }
      const options={providerId:row.runProviderId,attachments:row.pendingAttachments,
        target:row.target==='app'?undefined:row.target}
      // Only a deliberate continuation has a checkpoint but no run ID.
      // Persist its ID before dispatch, so a reload can only replay via GET.
      if(row.budget && !reconnect) {
        await replace({...row,runId:uuid(),goalJob:row.goalJob && {...row.goalJob,paused:false}})
      }
      if(row.goalJob) {
        let job=row.goalJob
        if(job.paused) {
          // A stopped request has no active ID. Only a deliberate resume can
          // start a replacement request, never a reload of the paused page.
          const runId=job.progress.phase==='checking'?undefined:row.runId??uuid()
          job={...job,paused:false,suggestion:undefined}
          await replace({...row,runId,pending:prompt,goalJob:job})
        }
        const showProgress=(goal:GoalProgress)=>{
          controller.signal.throwIfAborted()
          setRun({prompt,events:[...events],text:'',attachmentNames,goal})
        }
        const result=await runGoal(job,{
          signal:controller.signal,
          request:(goal,files)=>generate(prompt,files?{files,state:current?.state}:current,controller.signal,notify,
            {...options,id:row.runId!,resume:reconnect,mode:'goal',goal,continueFrom:row.budget?.id}),
          async verify(files,checks,signal) {
            const {verifyGoal}=await import('./preview/goal')
            signal.throwIfAborted()
            // Report against the exact phase persisted before this check,
            // including when it was re-opened after a reload.
            const progress=row.goalJob!.progress
            return traceChecks('verify',progress.attempt,notify,()=>
              verifyGoal(files,checks,signal,findings=>showProgress({...progress,findings})))
          },
          async persist(next) {
            const paused=Boolean(next.suggestion)
            await replace({...row,budget:undefined,runId:paused || next.progress.phase==='checking'?undefined:uuid(),
              goalJob:{...next,paused,events:[...events]}})
            reconnect=false
            showProgress(next.progress)
          },
        })
        controller.signal.throwIfAborted()
        if('pending' in result) {
          setDraft(prompt)
          setAttachments(row.pendingAttachments??[])
          return
        }
        await deliver({id:uuid(),createdAt:Date.now(),prompt,events,attachmentNames,...result})
        setMode('build')
        return
      }
      const result = await generate(prompt,current,controller.signal,notify,
        {...options,id:row.runId!,resume:reconnect,mode:row.runMode==='plan'?'plan':undefined,plan:row.proposal,
          continueFrom:row.budget?.id})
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
      await deliver({id:uuid(),createdAt:Date.now(),prompt,events,attachmentNames,...result})
    } catch(e) {
      setDraft(prompt)
      setAttachments(row.pendingAttachments??[])
      const phase=row.goalJob?.progress.phase
      if(persisted && e instanceof BudgetPaused && row.runMode!=='plan' &&
          (!row.goalJob || phase==='building' || phase==='repairing')) {
        await replace({...row,runId:undefined,budget:{...e.checkpoint,events},
          goalJob:row.goalJob && {...row.goalJob,events:[],paused:true}}).catch(failure)
        return
      }
      if(persisted && row.budget) {
        if(!controller.signal.aborted && !(e instanceof CheckpointExpired)) failure(e)
        // A 429 did not consume the checkpoint. A lost connection must keep
        // its run ID; reconnecting will replay that run's events from zero.
        if(row.runId && !(e instanceof ReconnectTimeout)) {
          await replace({...row,runId:undefined,budget:e instanceof RateLimited?row.budget:{...row.budget,invalid:true,events},
            goalJob:row.goalJob && {...row.goalJob,paused:true}}).catch(failure)
        }
        return
      }
      if (!controller.signal.aborted) failure(e)
      if(persisted && row.goalJob) {
        await save({...row,runId:e instanceof ReconnectTimeout?row.runId:undefined,
          goalJob:{...row.goalJob,paused:true},updatedAt:timestamp(row)},row).catch(failure)
      } else if(persisted && !(e instanceof ReconnectTimeout)) {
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
    budget={run?undefined:project?.budget} budgetReconnect={Boolean(project?.budget && project.runId)}
    resumeBudget={resumeBudget} discardBudget={discardBudget}
    proposal={run || project?.budget?undefined:project?.proposal}
    pausedGoal={!run && project?.goalJob?.paused?project.goalJob.progress:undefined}
    goalSuggestion={project?.goalJob?.suggestion} resumeGoal={resumeGoal}
    discardGoal={discardGoal} confirmGoal={confirmGoal} watchChecks={watchChecks}
    approvePlan={plan=>{review(false);void submit(draft,false,plan)}}
    open={navigate} home={()=>navigate('')} stop={()=>busy.current?.abort()} dismissError={()=>setError(null)} />
}

const root = createRoot(document.getElementById('root')!)
const shared=location.pathname.match(/^\/s\/([\w-]{24})$/)
if(shared) root.render(<Viewer id={shared[1]}/>)
else list().then(initial=>root.render(<Studio initial={initial} bootError={null}/>))
  .catch(()=>root.render(<Studio initial={[]} bootError="无法读取本地项目，请启用浏览器存储并刷新。"/>))
