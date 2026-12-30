import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowUp, ArrowUpRight, BrainCircuit, Check, ChevronDown, Layers3, RotateCcw, Square, WifiOff, X } from 'lucide-react'
import type { AppProps } from '../contract'
import { Overlay } from './Overlay'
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

const protocolNames = {
  chat:'Chat Completions',
  responses:'Responses',
  anthropic:'Anthropic Messages',
}

function ModelPicker({app,hasImages,close}:{app:AppProps;hasImages:boolean;close:()=>void}) {
  return <Overlay title="选择模型" close={close}>
    <div className="provider-picker">
      <p>{hasImages?'当前附有图片，仅可切换至支持识图的模型。':'从服务器已配置的模型中选择。切换仅影响后续生成，不会改写已有版本。'}</p>
      {app.providers.map(provider=>{
        const selected=app.providerId===provider.id
        return <button key={provider.id} aria-pressed={selected} className="provider-option"
          disabled={Boolean(app.run)||(hasImages&&!provider.vision)} onClick={()=>{app.selectProvider(provider.id);close()}}>
          <strong>{provider.label}</strong>
          <span>{provider.model}</span>
          <small>{protocolNames[provider.protocol]}{provider.vision?' · 可识图':''}</small>
          <span className="selection-mark">{selected && <Check size={14} strokeWidth={2.5}/>}</span>
        </button>
      })}
      <div className="provider-guide">
        {app.providers.length===1 && <p>当前仅启用一个模型。管理员可在服务端配置更多模型，密钥无需交给浏览器。</p>}
        <a href="https://github.com/qinains/AtomsDev/blob/main/docs/providers.md"
          target="_blank" rel="noopener noreferrer">模型配置指南<ArrowUpRight size={14}/></a>
      </div>
    </div>
  </Overlay>
}

export function Composer({ app, inspect }: {app:AppProps; inspect?:()=>void}) {
  const { project, run, draft, setDraft, submit, model, current } = app
  useTabDraft(app)
  const [choosing,choose]=useState(false)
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
    <form className={'composer'+(project?' compact':'')} {...attachments.handlers} onSubmit={e=>{e.preventDefault(); send()}}>
      <textarea id="idea" aria-label={project?'修改需求':'应用需求'} rows={3}
        maxLength={4000} value={draft} onChange={e=>setDraft(e.target.value)}
        placeholder={project?(current?'描述你想要的修改…':'描述你想要的应用…'):'描述你想构建的应用、功能和风格…'}
        onKeyDown={e=>{
          if (e.key==='Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode!==229) {
            e.preventDefault()
            send()
          }
        }}/>
      {attachments.tray}
      <div className="compose-controls">
        {attachments.button}
        {online ? <button className="model" title={model} type="button" aria-label="选择模型"
          aria-description={label} aria-haspopup="dialog" aria-expanded={choosing} disabled={Boolean(run) || !app.providers.length}
          onClick={()=>choose(true)}>
          <BrainCircuit size={17}/><span>{label || model || 'AI Agent'}</span>{!!app.providers.length && <ChevronDown size={14}/>}
        </button>
          : <div className="offline-status" role="status"><WifiOff size={16}/>离线 · 联网后可发送</div>}
        {project && inspect && <button type="button" className="icon usage-button" title="上下文详情" aria-label="上下文详情" onClick={inspect}>
          <Layers3/>{last && last.type==='usage' ? last.input.toLocaleString('en-US') : null}
        </button>}
        <div className="shortcut">{draft.length>3500?draft.length+'/4000':!project?'Shift + Enter 换行':''}</div>
        {run ? <button key="stop" className="primary stop" type="button" onClick={e=>{ e.preventDefault(); app.stop() }} title="停止生成" aria-label="停止生成"><Square size={14} fill="currentColor"/></button>
          : <button type="submit" className="primary send" title="发送需求" aria-label="发送需求" disabled={!ready}>
            {!project && '开始构建'}<ArrowUp strokeWidth={2.25} size={19}/>
          </button>}
      </div>
    </form>
    <Problem app={app} ready={ready} retry={send}/>
    {attachments.dialog}
    {choosing && <ModelPicker app={app} hasImages={attachments.hasImages} close={()=>choose(false)}/>}
  </>
}
