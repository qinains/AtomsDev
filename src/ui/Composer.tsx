import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowUp, BrainCircuit, ChevronDown, Clock3, Globe2, Layers3, MousePointerClick, Play, Plus, RotateCcw, Smartphone, Square, Target, WifiOff, X } from 'lucide-react'
import type { AppProps, PausedBuild } from '../contract'
import { PlanReview } from '../PlanReview'
import { ComposerMenu, type MenuAnchor } from './ComposerMenu'
import { goalLimit, modeOptions, resumeNotice, targetOptions } from './composerPlugins'
import { useAttachments } from './Attachments'
import { goalCommand } from '../goal/command'
import { pluginCommand, type PluginEntry } from '../workflow-plugins'
import { PluginCenter } from './PluginCenter'
import { totalUsage } from './usage'

export function when(timestamp: number) {
  return new Date(timestamp).toLocaleString('zh-CN', {month:'short', day:'numeric', hour:'2-digit', minute:'2-digit'})
}

function networkStatus(notify:()=>void) {
  window.addEventListener('online',notify)
  window.addEventListener('offline',notify)
  return ()=>{
    window.removeEventListener('online',notify)
    window.removeEventListener('offline',notify)
  }
}

function useTabDraft({project,draft,setDraft,run}:AppProps) {
  const key='atomsdev:draft:v1:'+(project?.id ?? 'home')
  const loaded=useRef('')
  useLayoutEffect(()=>{
    try {
      if (loaded.current!==key) {
        loaded.current=key
        // A failed/interrupted turn restored by the studio outranks a tab draft.
        if (!draft && !run) {
          const cached=sessionStorage.getItem(key)
          if (cached) setDraft(cached.slice(0,4000))
          return
        }
      }
      if (draft) sessionStorage.setItem(key,draft)
      else sessionStorage.removeItem(key)
    } catch { /* Storage can be disabled. Keep editing in React state. */ }
  },[key,draft,setDraft,Boolean(run)])
}

function Problem({app,ready,retry}: {app: AppProps; ready?:boolean; retry?:()=>void}) {
  if (!app.error) return null
  return <div className="problem" role="alert">
    <span>{app.error}</span>
    {app.project && !app.run && retry && app.draft.trim() && <button className="text-button" disabled={!ready} onClick={retry}><RotateCcw size={14}/>重试</button>}
    <button className="icon" title="关闭提示" onClick={app.dismissError}><X/></button>
  </div>
}

function BudgetPanel({app,budget,online}:{app:AppProps;budget:PausedBuild;online:boolean}) {
  const {expiresAt,steps,invalid}=budget
  const [expired,expire]=useState(()=>expiresAt<=Date.now())
  useEffect(()=>{
    const timer=setTimeout(()=>expire(true),Math.max(0,expiresAt-Date.now()))
    return ()=>clearTimeout(timer)
  },[expiresAt])
  const reconnect=app.budgetReconnect
  const stale=!reconnect && (expired || invalid)
  const stage=app.pausedGoal?.phase==='repairing'?'修复':'构建'
  return <>
    <div className="composer compact budget-paused">
      <strong><Clock3 size={16}/>{reconnect?'连接中断':stale?(invalid?'断点已失效':'断点已过期'):stage+'已暂停 · 本轮预算已用完'}</strong>
      <textarea aria-label="断点原需求" readOnly value={app.draft} rows={2}/>
      <small>{app.model} · 已执行 {steps} 步{app.attachments.length>0?' · '+app.attachments.length+' 份附件':''}</small>
      <small role="status">{reconnect?'仅接回原任务，不会重复提交。'
        :stale?'请放弃断点，编辑原需求后可从头重试。'
        :<>断点有效至 <time dateTime={new Date(expiresAt).toISOString()}>{new Date(expiresAt).toLocaleTimeString('zh-CN')}</time>。继续将占用 1 次生成额度。</>}</small>
      {!online && !stale && <small>已离线，联网后可继续。</small>}
      <div>
        <button type="button" className="text-button" onClick={app.discardBudget}>放弃断点</button>
        <button type="button" className="primary" onClick={app.resumeBudget} disabled={!online || stale}>
          <Play size={14}/>{reconnect?'接回原任务':'从断点继续'}
        </button>
      </div>
    </div>
    <Problem app={app}/>
  </>
}

export function Composer({ app, inspect }: {app:AppProps; inspect?:()=>void}) {
  const { project, run, draft, setDraft, submit, model, current } = app
  useTabDraft(app)
  const [menu,open]=useState<MenuAnchor|null>(null)
  const [entry,showPlugins]=useState<PluginEntry|null>(null)
  const planning=app.mode==='plan'
  const goal=app.mode==='goal'
  const mode=modeOptions[app.mode]
  const target=targetOptions[app.target]??targetOptions.app
  const phone=app.target==='expo'
  const previousWeb=useRef<Exclude<AppProps['target'],'expo'>>('app')
  const profiles=app.providers.filter(provider=>provider.model===model)
  const label=profiles.length>1 ? profiles.find(provider=>provider.id===app.providerId)?.label : model
  const online=useSyncExternalStore(networkStatus,()=>navigator.onLine)
  const attachments=useAttachments(app)
  if(app.budget && !run) return <BudgetPanel key={app.budget.id} app={app} budget={app.budget} online={online}/>
  if(app.pausedGoal && app.goalSuggestion && !run) return <>
    <div className="composer compact goal-approval">
      <small role="status">{online?'尚未开始构建。确认后继续生成并验收。':'尚未开始构建，联网后可确认。'}</small>
      <div>
        <button type="button" className="text-button" onClick={()=>app.discardGoal('original')}>保留原需求</button>
        <button type="button" className="text-button" onClick={()=>app.discardGoal('edit')}>修改建议</button>
        <button type="button" className="primary" disabled={!online} onClick={app.resumeGoal}>确认并构建</button>
      </div>
    </div>
    <Problem app={app}/>
  </>
  if(app.pausedGoal && !run) return <>
    <div className="composer compact goal-paused">
      <textarea id="idea" aria-label="暂停的目标" readOnly value={draft} rows={2}/>
      <small>{online?resumeNotice:'已离线，联网后可继续。'}放弃后可编辑原需求。</small>
      <div>
        <button type="button" className="text-button" onClick={()=>app.discardGoal()}>放弃目标</button>
        <button type="button" className="primary" onClick={app.resumeGoal} disabled={!online}><Play size={14}/>继续目标</button>
      </div>
    </div>
    <Problem app={app}/>
  </>
  const shortcut=goalCommand(draft)
  const command=shortcut===null?pluginCommand(draft):null
  const showGoal=!run && !command && (goal || shortcut!==null)
  const pluginsAvailable=!app.proposal && !attachments.blocked && !app.attachments.length
  const ready=!run && !attachments.blocked && draft.trim().length>0 && draft.length<=4000 &&
    (command ? pluginsAvailable && (online || command.kind!=='author') : online || shortcut==='')
  const send = () => {
    if (!ready) return
    if (command) showPlugins(command)
    else if (app.proposal) app.review(true)
    else submit(draft.trim())
  }
  const usage=totalUsage(run?.events??current?.events)
  return <>
    <PlanReview app={app}/>
    <form className={'composer'+(project?' compact':'')} {...attachments.handlers} onSubmit={e=>{e.preventDefault(); send()}}>
      <textarea id="idea" aria-label={project?'修改需求':'应用需求'} rows={3}
        maxLength={4000} value={draft} onChange={e=>setDraft(e.target.value)}
        placeholder={goal?'一句话描述目标，AI 帮你拟验收标准…':planning?'描述目标和约束，先生成计划…':current?'描述你想要的修改…':target.hint}
        aria-describedby={showGoal?'goal-notice':undefined}
        onKeyDown={e=>{
          if (e.key==='Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode!==229) {
            e.preventDefault()
            send()
          }
        }}/>
      {!project && goal && !run && !draft &&
        <button type="button" className="goal-example" onClick={()=>{
          setDraft('做一个计数器，初始显示 0，点击「+1」后显示 1，'+(phone?'点击「清零」后回到 0。':'刷新页面后仍显示 1。'))
          document.getElementById('idea')?.focus()
        }}><MousePointerClick size={15}/>填入示例：点击计数器</button>}
      {attachments.tray}
      {command && !run && <small className="plugin-command-hint">{!pluginsAvailable
        ? '请先移除附件或处理待确认计划，再使用插件命令。'
        : command.kind==='author' ? '将使用所选模型创建插件，不发送项目内容。' : '打开插件中心，不会直接生成应用。'}</small>}
      {showGoal && <div id="goal-notice" className="goal-notice" role="note">
        <Target size={15}/><div>
          <span>{shortcut===''?'按 Enter 切换到目标模式，或输入 /goal 做个读书打卡页。':'AI 拟定验收项，必要时请你确认。'}</span>
          <details><summary>{goalLimit}<ChevronDown size={13}/></summary>
            构建后在隔离浏览器自动验收，失败时修复一次并复验，无法判断的项目标为待确认。{resumeNotice}
          </details>
        </div>
      </div>}
      {!project && !phone && app.target!=='app' &&
        <button type="button" className="stack-caption" title="恢复通用网页" aria-label={'移除'+target.label+'，恢复通用网页'}
          onClick={()=>app.setTarget('app')}><span>{target.label}</span><X size={13}/></button>}
      <div className="compose-controls">
        {attachments.input}
        <button type="button" className="icon tools-trigger" title="更多工具" aria-label="更多工具"
          aria-haspopup="dialog" aria-expanded={menu?.kind==='tools'} disabled={Boolean(run)}
          onClick={e=>open({kind:'tools',button:e.currentTarget})}><Plus/></button>
        {!project && <div role="group" aria-label="创建类型" className="target-switch">
          <button type="button" aria-pressed={!phone} disabled={Boolean(run)}
            onClick={()=>{if(phone) app.setTarget(previousWeb.current)}}><Globe2 size={14}/>网页</button>
          <button type="button" aria-pressed={phone} disabled={Boolean(run)} onClick={()=>{
            if(app.target!=='expo') previousWeb.current=app.target
            app.setTarget('expo')
          }}><Smartphone size={14}/>手机应用</button>
        </div>}
        {project && inspect && <button type="button" className="icon usage-button" title="上下文详情" aria-label="上下文详情" onClick={inspect}>
          <Layers3/>{usage?.input.toLocaleString('en-US')}
        </button>}
        <div className="shortcut">{draft.length>3500?draft.length+'/4000':''}</div>
        {online ? <button className="model" title={model} type="button" aria-label="选择模型"
          aria-description={label} aria-haspopup="dialog" aria-expanded={menu?.kind==='provider'} disabled={Boolean(run) || !app.providers.length}
          onClick={e=>open({kind:'provider',button:e.currentTarget})}>
          <BrainCircuit size={17}/><span>{label || model || 'AI Agent'}</span>{!!app.providers.length && <ChevronDown size={14}/>}
        </button>
          : <div className="offline-status" role="status"><WifiOff size={16}/>离线<span> · 联网后可发送</span></div>}
        <button type="button" className="mode-trigger" title="选择模式" aria-label="选择模式"
          aria-haspopup="dialog" aria-expanded={menu?.kind==='mode'} disabled={Boolean(run)}
          onClick={e=>open({kind:'mode',button:e.currentTarget})}>
          <mode.Icon size={16}/>{mode.label}<ChevronDown size={14}/>
        </button>
        {run ? <button key="stop" className="primary stop" type="button" onClick={e=>{ e.preventDefault(); app.stop() }} title="停止生成" aria-label="停止生成"><Square size={14} fill="currentColor"/></button>
          : <button type="submit" className="primary send" title="发送需求" aria-label="发送需求" disabled={!ready}>
            <ArrowUp strokeWidth={2.25} size={19}/>
          </button>}
      </div>
    </form>
    <Problem app={app} ready={ready} retry={send}/>
    {attachments.dialog}
    {menu && !run && <ComposerMenu target={menu} app={app} hasImages={attachments.hasImages} chooseFile={attachments.chooseFile}
      goalBlock={!online?'已离线，联网后可开始。':attachments.blocked?'附件未就绪，请等待解析或返回处理附件。':''}
      showPlugins={pluginsAvailable?()=>showPlugins({kind:'browse'}):undefined} close={()=>open(null)}/>}
    {entry && !run && <PluginCenter app={app} entry={entry} close={()=>showPlugins(null)}/>}
  </>
}
