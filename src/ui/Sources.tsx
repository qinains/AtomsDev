import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronRight, Copy, Eye, EyeOff, FileCode2, FileJson, FileText, Folder, FolderOpen,
  PanelLeftClose, PanelLeftOpen,
} from 'lucide-react'
import type { Files } from '../contract'
import { projectSources } from '../preview/sources'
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

function CopySource({value}:{value:string}) {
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
  return <button title="复制源码" onClick={copy}><Copy/>{message||'复制'}</button>
}

export function Sources({files}:{files:Files}) {
  const {entry,template,files:generated} = useMemo(()=>projectSources(files),[files])
  const [scaffold,setScaffold] = useState<Files|null>()
  const [selected,select] = useState(entry)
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
  const value = sources[selected]
  if (typeof value!=='string') return <div role="alert">当前版本没有可查看的源码。</div>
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
      <CopySource key={selected} value={value}/>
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
      <pre key={selected}><span aria-hidden="true" className="lines">{value.split('\n').map((_,i)=>i+1).join('\n')}</span><code>{value}</code></pre>
    </div>
  </div>
}
