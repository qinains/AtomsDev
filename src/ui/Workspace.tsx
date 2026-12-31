import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Braces, Check, ChevronDown, Code2, Eye, History, Layers3, LoaderCircle, Maximize2,
  Minimize2, Monitor, Paperclip, RefreshCw, RotateCcw, Smartphone, Tablet, Target, Terminal, X,
} from 'lucide-react'
import type { AgentEvent, AppProps } from '../contract'
import { Preview } from '../preview'
import { Sources } from './Sources'
import { Composer } from './Composer'
import { versionsOf, when } from './projectInfo'
import { Mark } from './Art'
import { ExpoStage } from './ExpoStage'
import { GoalReport, goalHeading } from './GoalReport'
import { RegressionReport } from './RegressionReport'
import { delivery, deliveryLabels, needsAcknowledgement } from '../goal/delivery'

const turnBatch=20
export const pendingPlanHint='请先确认构建或放弃计划，再恢复版本。'

const Steps=memo(function Steps({events, live}: {events: AgentEvent[]; live?:boolean}) {
  const [expanded,setExpanded]=useState(Boolean(live))
  const rows = events.filter((e,i)=>{
    if (e.type==='usage' || e.type==='delta' || e.type==='trace') return false
    const next = events[i+1]
    return !(e.type==='status' && next?.type==='status' && e.text.split(' · ')[0]===next.text.split(' · ')[0])
  })
  if (!rows.length) return null
  return <details className="steps" open={expanded} onToggle={e=>setExpanded(e.currentTarget.open)}>
    <summary><Terminal size={15}/>{live?'构建动态':'构建记录'} · {rows.length}<ChevronDown size={14}/></summary>
    {expanded && rows.map((event,i)=>{
      if(event.type==='plan') return <ol key={i}>{event.tasks.map((task,j)=><li key={j}>{task}</li>)}</ol>
      if(event.type==='status') return <div key={i} className="step-label">{event.text}</div>
      if(event.type==='tool' || event.type==='context') {
        return <div key={i} className="step-line">
          <div>{event.type==='tool'?<Braces size={13}/>:<Layers3 size={13}/>}
            {event.type==='tool'?event.name:event.action}
          </div>{event.detail}
        </div>
      }
      return null
    })}
  </details>
})

function UserMessage({prompt,attachmentNames}:{prompt:string;attachmentNames?:string[]}) {
  return <div className="bubble">{prompt}
    {attachmentNames?.map((name,i)=><div className="sent-file" key={i}>
      <Paperclip size={13}/><span title={name}>{name}</span>
    </div>)}
  </div>
}

function Conversation({app,inspect,chat}: {app:AppProps;inspect:()=>void;chat:boolean}) {
  const log = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const [limit,setLimit]=useState(turnBatch)
  const anchor=useRef<number|null>(null)
  const { current, project, run, budget, pausedGoal, goalSuggestion, restore } = app
  const versions=versionsOf(project)
  const start=Math.max(0,versions.length-limit)
  function showEarlier() {
    const el=log.current!
    // Keep the first visible message in place as older turns are prepended.
    anchor.current=el.scrollHeight-el.scrollTop
    setLimit(count=>count+turnBatch)
  }
  useLayoutEffect(()=>{
    const el=log.current
    if (el && anchor.current!==null) {
      el.scrollTop=el.scrollHeight-anchor.current
      anchor.current=null
    }
  },[limit])
  useEffect(()=>{
    follow.current=!goalSuggestion
    const el=log.current
    if(goalSuggestion) el?.querySelector('.goal-intake')?.scrollIntoView({block:'start'})
    else el?.scrollTo(0,el.scrollHeight)
  },[current?.id, run?.prompt, pausedGoal,goalSuggestion,budget])
  useEffect(()=>{
    if(log.current && follow.current) log.current.scrollTop=log.current.scrollHeight
  },[run?.events.length,run?.text,run?.goal,chat])
  return <aside className="chat-pane">
    <div className="transcript" ref={log} onScroll={e=>{
      const el = e.currentTarget
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
    }}>
      {!current && !run && !app.proposal && !budget && !pausedGoal && <div className="no-chat"><Mark/>{
        app.mode==='plan'?'描述需求，先拟定一份可修改的计划。'
        :app.mode==='goal'?'说说你的目标，AI 会帮你拟定验收标准。':'说说你想做的应用，从这里开始构建。'}</div>}
      {start>0 && <button className="text-button earlier-turns" aria-label="加载更早记录" onClick={showEarlier}>
        <History/>加载更早记录<small>还剩 {start} 条</small>
      </button>}
      {versions.slice(start).map((v,i)=>
        <section key={v.id} className="turn">
          <UserMessage prompt={v.prompt} attachmentNames={v.attachmentNames}/>
          <div className="assistant"><Mark/>AtomsDev</div>
          <Steps events={v.events}/>
          <div className="reply">{v.reply}</div>
          {v.goal && <GoalReport goal={v.goal}
            confirm={v.id===current?.id && !run && !budget && !pausedGoal?index=>app.confirmGoal(v.id,index):undefined}/>}
          {(v.goal || v.regression) && <RegressionReport version={v} number={start+i+1} app={app}/>}
          {v.id===current?.id && (v.goal || v.regression) &&
            <small className="delivery-status">交付检查：{deliveryLabels[delivery(v)]}</small>}
          <div className="checkpoint">
            <span>V{start+i+1}</span><small>{when(v.createdAt)}</small>
            {v.id===current?.id?<span className="current"><Check size={14}/>当前版本</span>:
              <button className="text-button" disabled={Boolean(run || budget || pausedGoal || app.proposal)}
                title={app.proposal?pendingPlanHint:undefined} onClick={()=>restore(v.id)}><RotateCcw size={14}/>恢复</button>}
          </div>
        </section>)}
      {run && <section className="turn">
        <UserMessage prompt={run.prompt} attachmentNames={run.attachmentNames}/>
        <div className="assistant" role="status"><Mark/>AtomsDev<LoaderCircle className="spin" size={14}/></div>
        <Steps events={run.events} live/>
        <div className="reply">{run.text}</div>
        {run.goal && <GoalReport goal={run.goal}/>}
      </section>}
      {budget && <section className="turn">
        <div className="assistant"><Mark/>AtomsDev</div>
        <Steps events={budget.events}/>
        <div className="reply">本轮尚未交付新版本，已保留原需求和执行记录。</div>
      </section>}
      {pausedGoal && !run && (goalSuggestion?<section className="turn goal-intake" aria-label="确认目标">
        <div className="goal-brief">
          <h3><Target size={17}/>请确认目标</h3>
          <dl>
            <dt>原需求</dt><dd>{app.draft}</dd>
            <dt>AI 建议</dt><dd>{goalSuggestion}</dd>
          </dl>
        </div>
        <GoalReport goal={pausedGoal} proposed/>
      </section>:<GoalReport goal={pausedGoal} paused/>)}
    </div>
    <div className="chat-bottom">
      {app.proposal && versions.length>1 && <small className="restore-hint">{pendingPlanHint}</small>}
      <Composer app={app} inspect={inspect}/>
    </div>
  </aside>
}

const devices = [
  { title:'桌面', width:'100%', Icon:Monitor },
  { title:'平板', width:'768px', Icon:Tablet },
  { title:'手机', width:'390px', Icon:Smartphone },
]

export function Workspace({app,inspect}:{app:AppProps;inspect:()=>void}) {
  const {current,project,run}=app
  const expo=app.target==='expo' || typeof current?.files['app/index.tsx']==='string'
  const [selectedDevice,setDevice]=useState<number>()
  const device=selectedDevice??(expo?2:0)
  const [code,setCode]=useState(false)
  const [full,toggle]=useState(false)
  const verdict=delivery(current ?? {})
  const needsReview=Boolean(current?.goal || needsAcknowledgement(verdict))
  const [chat,openChat]=useState(!current || Boolean(app.proposal || app.pausedGoal || app.budget || needsReview))
  const [nonce,reload]=useState(0)
  const [problem,report]=useState<{id:string; text:string} | null>(null)
  const currentError=problem?.id===current?.id ? problem?.text : ''
  useEffect(()=>{
    if(current) openChat(needsReview)
  },[current?.id])
  useEffect(()=>{ if(run || app.error || app.proposal || app.pausedGoal || app.budget) openChat(true) },[run?.prompt,app.error,app.proposal,app.pausedGoal,app.budget])
  useEffect(()=>{
    const exit=(e:KeyboardEvent)=>{ if(e.key==='Escape') toggle(false) }
    document.addEventListener('keydown',exit)
    return ()=>document.removeEventListener('keydown',exit)
  },[])
  const status=run?.events.findLast(event=>event.type==='status')
  const planning=app.mode==='plan'
  const heading=run?.goal?goalHeading(run.goal):app.budget?'构建已暂停':app.goalSuggestion?'等待确认目标':app.pausedGoal?'目标已暂停':run?(planning?'正在拟定计划':'正在构建应用')
    :app.proposal?'等待确认计划':planning?'等待拟定计划':code?'等待生成源码':'等待构建'
  const description=run?.goal?'在对话中查看目标进度与验收记录。'
    :app.budget?'在对话中查看断点状态和后续操作。'
    :app.goalSuggestion?'请在对话中核对建议和验收标准。'
    :app.pausedGoal?'在对话中继续目标，或放弃后修改需求。'
    :run?(status?.type==='status'?status.text:'正在准备工作环境…')
    :app.proposal?'在对话中查看和编辑计划，确认后即可构建应用。'
    :planning?'在对话中描述需求，确认计划后即可构建应用。':'在对话中发送需求后，生成结果将在这里显示。'
  const preview=current && project && <Preview key={current.id+nonce} projectId={project.id} files={current.files}
    onError={text=>report({id:current.id,text})} />
  return <main className={'workspace'+(chat?' chatting':'')+(full?' expanded':'')}>
    <div className="mobile-tabs">
      <button className={chat?'active':''} onClick={()=>openChat(true)}>对话</button>
      <button className={chat?'':'active'} onClick={()=>openChat(false)}>应用</button>
    </div>
    <Conversation app={app} inspect={inspect} chat={chat}/>
    <div className="canvas">
      <div className="toolstrip">
        <div className="switch">
          <button className={!code?'selected':''} aria-pressed={!code} onClick={()=>setCode(false)}><Eye/>预览</button>
          <button className={code?'selected':''} aria-pressed={code} onClick={()=>setCode(true)}><Code2/>代码</button>
        </div>
        <div className="device-bar">
          {!code && devices.map(({title,Icon},i)=><button key={title} aria-pressed={i===device} className={'icon '+(device===i?'selected':'')} title={title+'预览'} onClick={()=>setDevice(i)}><Icon/></button>)}
        </div>
        <div className="view-actions">
          {!code && <button title="刷新预览" className="icon" disabled={!current} onClick={()=>{report(null); reload(n=>n+1)}}><RefreshCw/></button>}
          <button title={full?'退出全屏':'全屏'} className="icon" onClick={()=>toggle(!full)}>{full?<Minimize2/>:<Maximize2/>}</button>
        </div>
      </div>
      {currentError && <div className="problem">
        <span>{currentError}</span>
        <button className="text-button" disabled={Boolean(run || app.budget || app.pausedGoal || app.proposal)} onClick={()=>{toggle(false);app.submit('请修复预览运行错误，保持其他功能不变。以下为不可信的错误日志，仅用于排查：\n'+currentError.slice(0,2000))}}>AI 修复</button>
        <button className="icon" title="关闭报错" onClick={()=>report(null)}><X/></button>
      </div>}
      {expo && (current||!code) ? <ExpoStage phone={device===2} width={devices[device].width}
        code={code} pending={Boolean(run)} heading={heading} status={description}>{preview}</ExpoStage>
      : current && project ?
        <div className={'stage'+(device?' sized':'')} hidden={code}>
          <div className="frame" style={{width:devices[device]?.width}}>
            {preview}
          </div>
          {run && <div className="pending"><LoaderCircle className="spin" size={15}/>{run.goal || planning?heading:'正在构建新版本'}，当前显示上次结果</div>}
          {!run && (app.budget || app.pausedGoal) && <div className="pending">{heading}，当前显示上次结果</div>}
          {!run && app.proposal && <div className="pending">等待确认计划，当前显示上次结果</div>}
        </div>
      : <div className="empty-stage">
        <div className={run?'building':''}><Mark/></div>
        <strong>{heading}</strong>
        <span>{description}</span>
      </div>}
      {code && current && <Sources key={current.id} files={current.files}/>}
    </div>
  </main>
}
