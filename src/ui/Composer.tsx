import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowUp, BrainCircuit, ChevronDown, ClipboardList, Globe2, Hammer, Layers3, Plus, RotateCcw, Smartphone, Square, WifiOff, X } from 'lucide-react'
import type { AppProps } from '../contract'
import { PlanReview } from '../PlanReview'
import { ComposerMenu, type MenuAnchor } from './ComposerMenu'
import { targetOptions } from './composerPlugins'
import { useAttachments } from './Attachments'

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

function Problem({app,ready,retry}: {app: AppProps; ready:boolean; retry:()=>void}) {
  if (!app.error) return null
  return <div className="problem" role="alert">
    <span>{app.error}</span>
    {app.project && !app.run && app.draft.trim() && <button className="text-button" disabled={!ready} onClick={retry}><RotateCcw size={14}/>重试</button>}
    <button className="icon" title="关闭提示" onClick={app.dismissError}><X/></button>
  </div>
}

export function Composer({ app, inspect }: {app:AppProps; inspect?:()=>void}) {
  const { project, run, draft, setDraft, submit, model, current } = app
  useTabDraft(app)
  const [menu,open]=useState<MenuAnchor|null>(null)
  const planning=app.mode==='plan'
  const target=targetOptions[app.target]??targetOptions.app
  const phone=app.target==='expo'
  const previousWeb=useRef<Exclude<AppProps['target'],'expo'>>('app')
  const profiles=app.providers.filter(provider=>provider.model===model)
  const label=profiles.length>1 ? profiles.find(provider=>provider.id===app.providerId)?.label : model
  const online=useSyncExternalStore(networkStatus,()=>navigator.onLine)
  const attachments=useAttachments(app)
  const ready=online && !run && !attachments.blocked && draft.trim().length>0 && draft.length<=4000
  const send = () => {
    if (ready) submit(draft.trim())
  }
  const last = (run?.events || current?.events)?.findLast(e=>e.type==='usage')
  return <>
    <PlanReview app={app}/>
    <form className={'composer'+(project?' compact':'')} {...attachments.handlers} onSubmit={e=>{e.preventDefault(); send()}}>
      <textarea id="idea" aria-label={project?'修改需求':'应用需求'} rows={3}
        maxLength={4000} value={draft} onChange={e=>setDraft(e.target.value)}
        placeholder={planning?'描述目标和约束，先生成计划…':current?'描述你想要的修改…':target.hint}
        onKeyDown={e=>{
          if (e.key==='Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode!==229) {
            e.preventDefault()
            send()
          }
        }}/>
      {attachments.tray}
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
          <Layers3/>{last && last.type==='usage' ? last.input.toLocaleString('en-US') : null}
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
          {planning?<ClipboardList size={16}/>:<Hammer size={16}/>}{planning?'计划':'构建'}<ChevronDown size={14}/>
        </button>
        {run ? <button key="stop" className="primary stop" type="button" onClick={e=>{ e.preventDefault(); app.stop() }} title="停止生成" aria-label="停止生成"><Square size={14} fill="currentColor"/></button>
          : <button type="submit" className="primary send" title="发送需求" aria-label="发送需求" disabled={!ready}>
            <ArrowUp strokeWidth={2.25} size={19}/>
          </button>}
      </div>
    </form>
    <Problem app={app} ready={ready} retry={send}/>
    {attachments.dialog}
    {menu && !run && <ComposerMenu target={menu} app={app} hasImages={attachments.hasImages} chooseFile={attachments.chooseFile} close={()=>open(null)}/>}
  </>
}
