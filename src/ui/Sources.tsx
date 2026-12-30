import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronRight, Copy, Eye, EyeOff, FileCode2, FileJson, FileText, Folder, FolderOpen,
  ListIndentIncrease, LoaderCircle, PanelLeftClose, PanelLeftOpen,
} from 'lucide-react'
import type { Files } from '../contract'
import { projectSources } from '../preview/sources'
import { canFormat } from './formatSource'
import type { SourceToken } from './sourceTokens'
import './sources.css'

const narrow = '(max-width: 760px)'
const isHidden = (path:string) => path.split('/').some(part => part.startsWith('.'))

interface TreeProps {
  paths:string[]
  selected:string
  pick:(path:string)=>void
  prefix?:string
}

function FileTree({paths,selected,pick,prefix=''}:TreeProps) {
  const [expandedFolders,setExpanded] = useState<Record<string,boolean>>({})
  const folders = new Map<string,string[]>()
  const files:string[] = []
  for (const path of paths) {
    const slash = path.indexOf('/',prefix.length)
    if (slash < 0) files.push(path)
    else {
      const name = path.slice(prefix.length,slash)
      if (!folders.has(name)) folders.set(name,[])
      folders.get(name)!.push(path)
    }
  }
  return <ul>
    {Array.from(folders,([name,children])=>{
      const expanded = expandedFolders[name] ?? !prefix
      const Icon = expanded ? FolderOpen : Folder
      return <li key={name}>
        <button aria-expanded={expanded} title={prefix+name+'/'}
          onClick={()=>setExpanded({...expandedFolders,[name]:!expanded})}>
          <ChevronRight className="folder-arrow"/><Icon className="folder-icon"/><span>{name}</span>
        </button>
        <div hidden={!expanded}>
          <FileTree paths={children} selected={selected} pick={pick} prefix={prefix+name+'/'}/>
        </div>
      </li>
    })}
    {files.map(path=>{
      const name = path.slice(prefix.length)
      const Icon = name.endsWith('.json') ? FileJson : isHidden(path) || name.endsWith('.md') ? FileText : FileCode2
      return <li key={path}>
        <button title={path} aria-current={path===selected} onClick={()=>pick(path)}>
          <Icon className="file-icon"/><span>{name}</span>
        </button>
      </li>
    })}
  </ul>
}

interface SourceView {
  value:string
  tokens?:SourceToken[]
  failed?:boolean
}

function useSourceView(path:string, source:string, format:boolean) {
  const request = useMemo(()=>({path,source,format}),[path,source,format])
  const [result,setResult] = useState<{request:typeof request; view:SourceView}>()
  const supported = canFormat(path)
  useEffect(()=>{
    if (!supported) return
    let worker:Worker
    let timeout:number
    const stop = ()=>{
      clearTimeout(timeout)
      worker?.terminate()
    }
    const done = (view:SourceView)=>{
      stop()
      setResult({request,view})
    }
    const fallback = ()=>done({value:request.source,failed:true})
    try {
      worker = new Worker(new URL('./source.worker.ts', import.meta.url), {type:'module'})
      worker.onmessage = ({data})=>done(data)
      worker.onerror = event=>{ event.preventDefault(); fallback() }
      timeout = window.setTimeout(fallback, 8000)
      worker.postMessage(request)
    } catch { fallback() }
    return stop
  },[request,supported])
  const view = result?.request===request ? result.view : undefined
  return {supported, busy:supported && !view, value:view?.value ?? source, tokens:view?.tokens, failed:view?.failed}
}

function CopySource({value,busy}:{value:string;busy:boolean}) {
  const [message,setMessage] = useState('')
  useEffect(()=>{
    if (!message) return
    const timer = setTimeout(()=>setMessage(''),2000)
    return ()=>clearTimeout(timer)
  },[message])
  const copy = async()=>{
    try {
      await navigator.clipboard.writeText(value)
      setMessage('已复制')
    } catch { setMessage('请手动复制') }
  }
  return <button title="复制源码" disabled={busy} onClick={copy}><Copy/>{message||'复制'}</button>
}

export function Sources({files}:{files:Files}) {
  const {entry,template,files:generated} = useMemo(()=>projectSources(files),[files])
  const [scaffold,setScaffold] = useState<Files|null>()
  const [selected,select] = useState(entry)
  const [format,setFormat] = useState(true)
  const [showHidden,setShowHidden] = useState(false)
  const [open,setOpen] = useState(()=>!matchMedia(narrow).matches)
  const toggle = useRef<HTMLButtonElement>(null)
  useEffect(()=>{
    if (!template) return
    let active = true
    template.files().then(
      data=>{ if (active) setScaffold(data) },
      ()=>{ if (active) setScaffold(null) },
    )
    return ()=>{ active = false }
  },[template])
  useEffect(()=>{
    const media = matchMedia(narrow)
    const resize = ()=>setOpen(!media.matches)
    media.addEventListener('change',resize)
    return ()=>media.removeEventListener('change',resize)
  },[])
  const sources = { ...scaffold, ...generated }
  const paths = Object.keys(sources).filter(path=>showHidden || !isHidden(path)).sort()
  const source = sources[selected]
  const {supported,busy,value,tokens,failed} = useSourceView(selected,source,format)
  const highlighted = useMemo(()=>tokens?.map(([classes,text],i)=>
    classes ? <span key={i} className={classes}>{text}</span> : text),[tokens])
  if (typeof source!=='string') return <div role="alert">当前版本没有可查看的源码。</div>
  const close = ()=>{
    setOpen(false)
    toggle.current?.focus()
  }
  const pick = (path:string)=>{
    select(path)
    if (matchMedia(narrow).matches) close()
  }
  return <div className="sources" onKeyDown={event=>{
    if (event.key==='Escape' && open && matchMedia(narrow).matches) {
      event.stopPropagation()
      close()
    }
  }}>
    <div className="source-toolbar">
      <button ref={toggle} title={open?'收起目录':'展开目录'} aria-expanded={open} onClick={()=>setOpen(!open)}>
        {open?<PanelLeftClose/>:<PanelLeftOpen/>}目录
      </button>
      <span className="source-path" title={selected}>{selected}</span>
      {failed && <small role="status">已显示原文</small>}
      {supported && <button className="source-format" aria-label="格式化代码" aria-pressed={format}
        title={format?'查看原始源码':'格式化代码'} onClick={()=>setFormat(!format)}>
        {busy?<LoaderCircle className="spin"/>:<ListIndentIncrease/>}<span>格式化</span>
      </button>}
      <CopySource key={selected+format} value={value} busy={busy && format}/>
    </div>
    <div className="source-body">
      {open && <div className="source-shade" onClick={close}/>}
      <nav aria-label="项目文件" hidden={!open}>
        <div className="source-label">
          项目文件
          <button title={showHidden?'隐藏点文件':'显示隐藏文件'} aria-pressed={showHidden} onClick={()=>{
            if (showHidden && isHidden(selected)) select(entry)
            setShowHidden(!showHidden)
          }}>{showHidden?<Eye/>:<EyeOff/>}隐藏文件</button>
        </div>
        {template && !scaffold && <small role="status">{scaffold===null?'模板加载失败，仅显示项目源码':'正在加载模板…'}</small>}
        <FileTree paths={paths} selected={selected} pick={pick}/>
      </nav>
      <pre key={selected} aria-busy={busy}><span aria-hidden="true" className="lines">{value.split('\n').map((_,i)=>i+1).join('\n')}</span><code>{highlighted ?? value}</code></pre>
    </div>
  </div>
}
