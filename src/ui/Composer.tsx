import { ArrowUp, BrainCircuit, Layers3, RotateCcw, Square, X } from 'lucide-react'
import type { AppProps } from '../contract'

export function when(timestamp: number) {
  return new Date(timestamp).toLocaleString('zh-CN', {month:'short', day:'numeric', hour:'2-digit', minute:'2-digit'})
}

function Problem({app}: {app: AppProps}) {
  if (!app.error) return null
  return <div className="problem" role="alert">
    <span>{app.error}</span>
    {app.project && !app.run && app.draft.trim() && <button className="text-button" onClick={()=>app.submit(app.draft)}><RotateCcw size={14}/>重试</button>}
    <button className="icon" title="关闭提示" onClick={app.dismissError}><X/></button>
  </div>
}

export function Composer({ app, inspect }: {app:AppProps; inspect?:()=>void}) {
  const { project, run, draft, setDraft, submit, model, current } = app
  const send = () => {
    if (!run && draft.trim() && draft.length <= 4000) submit(draft.trim())
  }
  const last = (run?.events || current?.events)?.findLast(e=>e.type==='usage')
  return <>
    <form className={'composer'+(project?' compact':'')} onSubmit={e=>{e.preventDefault(); send()}}>
      <textarea id="idea" aria-label={project?'修改需求':'应用需求'} rows={3}
        maxLength={4000} value={draft} onChange={e=>setDraft(e.target.value)}
        placeholder={project?(current?'描述你想要的修改…':'描述你想要的应用…'):'描述你想构建的应用、功能和风格…'}
        onKeyDown={e=>{
          if (e.key==='Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode!==229) {
            e.preventDefault()
            send()
          }
        }}/>
      <div className="compose-controls">
        <div className="model" title={model}><BrainCircuit size={17}/><span>{model || 'AI Agent'}</span></div>
        {project && inspect && <button type="button" className="icon usage-button" title="上下文详情" aria-label="上下文详情" onClick={inspect}>
          <Layers3/>{last && last.type==='usage' ? last.input.toLocaleString('en-US') : null}
        </button>}
        <div className="shortcut">{draft.length>3500?draft.length+'/4000':!project?'Shift + Enter 换行':''}</div>
        {run ? <button key="stop" className="primary stop" type="button" onClick={e=>{ e.preventDefault(); app.stop() }} title="停止生成" aria-label="停止生成"><Square size={14} fill="currentColor"/></button>
          : <button type="submit" className="primary send" title="发送需求" aria-label="发送需求" disabled={!draft.trim() || draft.length>4000}>
            {!project && '开始构建'}<ArrowUp strokeWidth={2.25} size={19}/>
          </button>}
      </div>
    </form>
    <Problem app={app}/>
  </>
}
