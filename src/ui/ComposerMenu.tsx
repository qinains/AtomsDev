import { useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ArrowUpRight, Check, ChevronLeft, ChevronRight } from 'lucide-react'
import type { AppProps } from '../contract'
import { composerPlugins, goalLimit, modeIds, modeOptions, targetOptions, webTargets, type ComposerPlugin } from './composerPlugins'

const protocolNames = {
  chat:'Chat Completions',
  responses:'Responses',
  anthropic:'Anthropic Messages',
}

const labels = { tools:'更多工具', provider:'选择模型', mode:'选择模式' }
export type MenuAnchor = {kind:keyof typeof labels; button:HTMLButtonElement}
type Options = {
  target:MenuAnchor
  app:AppProps
  close:()=>void
  hasImages:boolean
  chooseFile?:()=>void
  showPlugins?:()=>void
}

function Providers({app,hasImages,close}:Options) {
  return <div className="provider-picker">
    {hasImages && <p>当前附有图片，仅可切换至支持识图的模型。</p>}
    {app.providers.map(provider=>{
      const selected=app.providerId===provider.id
      return <button key={provider.id} aria-pressed={selected} className="provider-option"
        disabled={Boolean(app.run)||(hasImages&&!provider.vision)} onClick={()=>{app.selectProvider(provider.id);close()}}>
        <strong>{provider.label}</strong>
        {provider.id===app.defaultProvider && <span className="recommended">推荐</span>}
        {provider.model!==provider.label && <span className="provider-model">{provider.model}</span>}
        <small>{protocolNames[provider.protocol]}{provider.vision?' · 可识图':''}</small>
        {selected && <Check size={16} className="option-check"/>}
      </button>
    })}
    <div className="provider-guide">
      {app.providers.length===1 && <p>仅启用一个模型，管理员可在服务端配置更多模型。</p>}
      <a href="https://github.com/qinains/AtomsDev/blob/main/docs/providers.md"
        target="_blank" rel="noopener noreferrer">模型配置指南<ArrowUpRight size={14}/></a>
    </div>
  </div>
}

function Modes({app,close}:Options) {
  return modeIds.map(id=>{
    const {label,Icon,hint}=modeOptions[id]
    return <button className="mode-option" key={id} aria-pressed={app.mode===id}
      disabled={Boolean(app.run || app.proposal && id!=='build')} onClick={()=>{app.setMode(id); close()}}>
      <Icon size={17}/><div><strong>{label}</strong><small>{hint}</small></div>
      {app.mode===id && <Check size={16} className="option-check"/>}
    </button>
  })
}

function Plugins({app,close,chooseFile,showPlugins}:Options) {
  const [plugin,select]=useState<ComposerPlugin|null>(null)
  const [error,warn]=useState('')
  const [goal,describe]=useState('')
  const [criteria,specify]=useState('')
  const panel=useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{
    const body=panel.current!
    const initial=body.querySelector<HTMLElement>('input,.prompt-option,[aria-pressed=true]') ?? body.querySelector('button')
    initial?.focus()
  },[plugin])

  const append=(change:string)=>{
    const value=app.draft ? app.draft+'\n\n'+change : change
    if(value.length>4000) {
      warn('合并后超过 4,000 字符，请先精简需求。')
      return
    }
    // Close the modal and commit the textarea before moving the caret.
    // A next-frame callback can overwrite a subsequent selection.
    flushSync(()=>{
      app.setDraft(value)
      if(plugin?.kind==='goal') app.setMode('goal')
      close()
    })
    const input=document.querySelector<HTMLTextAreaElement>('#idea')
    input?.focus()
    input?.setSelectionRange(value.length,value.length)
  }
  return <div ref={panel}>
    {!plugin ? composerPlugins.map((group,i)=><div className="menu-group" key={i}>
      {group.filter(item=>item.kind!=='webSettings' || (!app.project && app.target!=='expo'))
        .map(item=><button key={item.label} disabled={item.kind==='attachment' && !chooseFile || item.kind==='goal' && Boolean(app.proposal) || item.kind==='plugins' && !showPlugins}
        onClick={()=>{
          if(item.kind==='attachment') {close();chooseFile?.()}
          else if(item.kind==='plugins') {close();showPlugins?.()}
          else select(item)
        }}>
        <item.icon size={17}/><span>{item.label}</span>
        {item.kind!=='attachment'?<ChevronRight size={15}/>:<small>图片、文档</small>}
      </button>)}
    </div>) : <>
      <button className="tools-back" onClick={()=>{select(null);warn('')}}><ChevronLeft size={15}/>{plugin.label}</button>
      {plugin.kind==='webSettings' && webTargets.map(id=>{
        const {icon:Icon,label,description}=targetOptions[id]
        return <button key={id} className="mode-option" aria-pressed={app.target===id}
          onClick={()=>{app.setTarget(id);close()}}>
          <Icon size={17}/><div><strong>{label}</strong><small>{description}</small></div>
          {app.target===id && <Check size={16} className="option-check"/>}
        </button>
      })}
      {plugin.kind==='goal' && <form className="goal-form" onSubmit={e=>{
        e.preventDefault()
        if(goal.trim()&&criteria.trim()) append('目标：'+goal.trim()+'\n验收标准：'+criteria.trim())
      }}>
        <label>应用目标<input required value={goal} placeholder="例如：跟踪团队任务" onChange={e=>describe(e.target.value)}/></label>
        <label>验收标准<textarea required rows={2} value={criteria} placeholder="例如：按负责人筛选，刷新后仍保留" onChange={e=>specify(e.target.value)}/></label>
        <small>加入后切换到目标模式，不会自动发送。发送后{goalLimit}。</small>
        <button className="primary dark" type="submit" disabled={!goal.trim()||!criteria.trim()}>加入需求</button>
      </form>}
      {plugin.kind==='choices' && plugin.options.map(({label,description,colors})=>
        <button key={label} className="prompt-option" onClick={()=>append(plugin.prefix+'：'+label+'。'+description)}>
          <strong>{label}</strong>
          {colors && <span aria-hidden="true">{colors.map(color=><i style={{background:color}} key={color}/>)}</span>}
          <small>{description}</small>
        </button>)}
      {error && <div className="problem" role="alert">{error}</div>}
    </>}
  </div>
}

export function ComposerMenu(options:Options) {
  const {target:{kind,button}, close}=options
  const ref=useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{
    const dialog=ref.current!
    dialog.showModal()
    const position=()=>{
      const rect=button.getBoundingClientRect()
      const above=rect.top-16
      const below=innerHeight-rect.bottom-16
      const up=above>=dialog.scrollHeight || above>below
      dialog.style.maxHeight=Math.max(0,up?above:below)+'px'
      const x=kind==='tools'?rect.left:rect.right-dialog.offsetWidth
      dialog.style.left=Math.max(8,Math.min(x,innerWidth-dialog.offsetWidth-8))+'px'
      dialog.style.top=(up?rect.top-dialog.offsetHeight-8:rect.bottom+8)+'px'
    }
    position()
    const resize=new ResizeObserver(position)
    resize.observe(dialog)
    window.addEventListener('resize',position)
    const initial=dialog.querySelector<HTMLElement>('[aria-pressed=true]:enabled') ?? dialog.querySelector('button:enabled')
    initial?.focus()
    return ()=>{
      resize.disconnect()
      window.removeEventListener('resize',position)
      dialog.close()
      button.focus({preventScroll:true})
    }
  },[kind,button])
  return <dialog ref={ref} aria-label={labels[kind]} className={'composer-menu '+kind+'-menu'}
    onCancel={close} onClick={e=>{if(e.target===ref.current) close()}}>
    {kind==='provider'?<Providers {...options}/>:kind==='mode'?<Modes {...options}/>:<Plugins {...options}/>}
    {kind!=='provider' && options.app.proposal && <small className="mode-lock">请先查看计划，确认构建或放弃后再切换模式。</small>}
  </dialog>
}
