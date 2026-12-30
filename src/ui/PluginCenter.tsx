import { useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight, Check, ChevronLeft, ChevronRight, Download, FileJson, Globe2, LoaderCircle,
  MessageSquareText, PackageOpen, PencilLine, Puzzle, ShieldCheck, Sparkles, Upload,
} from 'lucide-react'
import { parsePlugin, renderPlugin, type WorkflowPlugin } from '../../shared/workflow-plugin'
import type { AppProps } from '../contract'
import {
  authorPlugin, fetchPlugin, listPlugins, pluginCommand, removePlugin,
  savePlugin, setPluginEnabled, type PluginEntry,
} from '../workflow-plugins'
import { modeOptions } from './composerPlugins'
import { catalog } from './pluginGallery'
import { Overlay } from './Overlay'
import './plugin-center.css'

type Props={app:AppProps;entry:PluginEntry;close:()=>void}
type Installed=ReturnType<typeof listPlugins>[number]
const starter:WorkflowPlugin={
  schema:1,name:'页面润色',command:'polish',version:'1.0.0',mode:'build',
  description:'为当前页面补充设计要求。',template:'保持功能不变，将界面调整为{{style}}风格。',
  fields:[{key:'style',label:'视觉风格',initial:'简洁明亮'}],
}
const json=(plugin:WorkflowPlugin)=>JSON.stringify(plugin,null,2)
const message=(error:unknown)=>error instanceof Error?error.message:'操作未完成，请重试。'

function download(plugin:WorkflowPlugin) {
  const url=URL.createObjectURL(new Blob([json(plugin)],{type:'application/json'}))
  const link=document.createElement('a')
  link.href=url
  link.download=plugin.command+'.json'
  try { link.click() } finally { setTimeout(()=>URL.revokeObjectURL(url),1000) }
}

function Identity({plugin}:{plugin:WorkflowPlugin}) {
  return <div className="pc-identity">
    <strong>{plugin.name}</strong><small>v{plugin.version}</small>
    <span>{modeOptions[plugin.mode].label}</span>
    <code>/{plugin.command}</code>
  </div>
}

function PluginCard({item,edit,use,change}:{
  item:Installed;edit:()=>void;use:()=>void;change:(action:()=>void,status:string)=>void
}) {
  const {plugin,enabled}=item
  const [removing,confirm]=useState(false)
  return <article className="plugin-installed">
    <Identity plugin={plugin}/>
    <p>{plugin.description}</p>
    {removing?<div className="pc-actions">
      <span>从本机移除？</span>
      <button className="text-button" onClick={()=>confirm(false)}>取消</button>
      <button className="primary danger" onClick={()=>change(()=>removePlugin(plugin.command),'已卸载 '+plugin.name)}>确认卸载</button>
    </div>:<div className="pc-actions">
      <button className="primary dark" disabled={!enabled} onClick={use}>使用</button>
      <button className="text-button" onClick={()=>change(()=>setPluginEnabled(plugin.command,!enabled),
        (enabled?'已停用 ':'已启用 ')+plugin.name)}>{enabled?'停用':'启用'}</button>
      <button className="text-button" onClick={edit}>编辑</button>
      <button className="text-button pc-export" title="导出 JSON" aria-label="导出 JSON"
        onClick={()=>change(()=>download(plugin),'已导出 '+plugin.name)}>
        <Download size={14}/><span>导出 JSON</span></button>
      <button className="text-button" onClick={()=>confirm(true)}>卸载</button>
    </div>}
  </article>
}

function Review({source,raw,items,save}:{
  source:string;raw:string;items:Installed[];save:(plugin:WorkflowPlugin)=>void
}) {
  const [text,edit]=useState(raw)
  let plugin:WorkflowPlugin|undefined
  let error=''
  try { plugin=parsePlugin(JSON.parse(text)) }
  catch(e) { error=e instanceof SyntaxError?'JSON 格式不正确，请检查引号、括号和逗号。':message(e) }
  const previous=items.find(item=>item.plugin.command===plugin?.command)?.plugin
  return <>
    <small className="pc-source">来源：{source}</small>
    <div className="pc-notice"><ShieldCheck size={17}/><span><strong>权限</strong> · 仅在本机保存模板。使用时可填入草稿并切换模式，不会自动发送或执行代码。发送前请核对正文。</span></div>
    {plugin && <section className="pc-manifest" aria-label="插件预览">
      <Identity plugin={plugin}/>
      <p>{plugin.description}</p>
      <pre>{plugin.template}</pre>
      {plugin.fields.map(field=><small key={field.key}>
        <code>{field.key}</code> · {field.label}：{field.initial||'待填写'}
      </small>)}
    </section>}
    <label className="pc-field">插件 JSON
      <textarea className="pc-json" aria-label="插件 JSON" value={text} spellCheck={false} rows={6} onChange={e=>edit(e.target.value)}/>
    </label>
    {error && <div role="alert">{error}</div>}
    {previous && <div className="pc-notice">将替换本机同名命令 /{previous.command}（{previous.name} v{previous.version}）。</div>}
    <button className="primary pc-submit" disabled={!plugin} onClick={()=>plugin && save(plugin)}>
      <Check size={16}/>{previous?'确认更新':'确认安装'}
    </button>
  </>
}

function UsePlugin({app,plugin,value,close}:{
  app:AppProps;plugin:WorkflowPlugin;value:string;close:()=>void
}) {
  const [params,update]=useState<Record<string,string>>(()=>Object.fromEntries(
    plugin.fields.map((field,i)=>[field.key,i===0 && value?value:field.initial])))
  const append=app.draft && !pluginCommand(app.draft)
  const missing=plugin.fields.some(field=>!params[field.key].trim())
  let draft='',error=''
  try {
    const body=renderPlugin(plugin,params)
    draft=append?app.draft+'\n\n'+body:body
    if(draft.length>4000) error='合并后超过 4,000 字符，请缩短参数或原需求。'
  } catch(e) { error=message(e) }
  return <>
    <Identity plugin={plugin}/>
    {plugin.fields.map(field=><label key={field.key} className="pc-field">{field.label}
      <textarea rows={1} aria-label={field.label} value={params[field.key]} maxLength={500}
        onChange={e=>update({...params,[field.key]:e.target.value})}/>
    </label>)}
    {value && !plugin.fields.length && <small>此插件不接受参数，命令后的文字不会填入。</small>}
    <h3>草稿预览</h3>
    <pre className="pc-preview">{draft}</pre>
    <p>{append?'追加至已有需求':'填入需求框'}，切换到「{modeOptions[plugin.mode].label}」模式，不会自动发送。</p>
    {error?<div role="alert">{error}</div>:missing && <small>请填写全部参数。</small>}
    <button className="primary pc-submit" disabled={Boolean(error || missing || !draft.trim())}
      onClick={()=>{
        app.setMode(plugin.mode)
        app.setDraft(draft)
        close()
        requestAnimationFrame(()=>document.getElementById('idea')?.focus())
      }}>填入草稿</button>
  </>
}

const headings={author:'对话创作',install:'导入插件',review:'检查并安装',use:'使用插件'}

export function PluginCenter({app,entry,close}:Props) {
  const [screen,navigate]=useState<PluginEntry['kind']|'review'>(entry.kind)
  const [items,setItems]=useState(listPlugins)
  const [prompt,describe]=useState(entry.kind==='author'?entry.prompt:'')
  const [url,setUrl]=useState(entry.kind==='install'?entry.url:'')
  const [intent,select]=useState(entry.kind==='use'?entry:{command:'',value:''})
  const [candidate,preview]=useState({raw:'',source:''})
  const [error,warn]=useState('')
  const [status,notify]=useState('')
  const [busy,wait]=useState(false)
  const active=useRef<AbortController|null>(null)
  const file=useRef<HTMLInputElement>(null)
  const body=useRef<HTMLDivElement>(null)
  const chosen=items.find(item=>item.plugin.command===intent.command)

  function show(next:typeof screen) {
    warn('')
    notify('')
    navigate(next)
  }
  function change(action:()=>void,result:string) {
    notify('')
    try {
      action()
      setItems(listPlugins())
      show('browse')
      notify(result)
    } catch(e) { warn(message(e)) }
  }
  function install(plugin:WorkflowPlugin) {
    const latest=listPlugins()
    const sameCommand=(item:Installed)=>item.plugin.command===plugin.command
    if(JSON.stringify(items.find(sameCommand))!==JSON.stringify(latest.find(sameCommand))) {
      setItems(latest)
      warn('本机的同名插件已变化，请重新核对后确认。')
      return
    }
    change(()=>savePlugin(plugin),'已保存 '+plugin.name+'，输入 /'+plugin.command+' 即可使用。')
  }
  function review(raw:string,source:string) {
    preview({raw,source})
    show('review')
  }
  function cancel() {
    active.current?.abort()
    active.current=null
    wait(false)
  }
  async function load(source:string,read:(signal:AbortSignal)=>Promise<string>) {
    if(active.current) return
    const controller=new AbortController()
    active.current=controller
    warn('')
    wait(true)
    try {
      const raw=await read(controller.signal)
      if(!controller.signal.aborted) review(raw,source)
    } catch(e) {
      if(!controller.signal.aborted) warn(message(e))
    } finally {
      if(active.current===controller) {
        active.current=null
        wait(false)
      }
    }
  }
  function author() {
    return load('对话创作 · '+app.model,async signal=>json(await authorPlugin(prompt.trim(),app.providerId||undefined,signal)))
  }
  useEffect(()=>{
    // Defer the initial request so a Strict Mode effect replay can cancel it before dispatch.
    const timer=entry.kind==='author' && entry.prompt.trim()?setTimeout(author,0):undefined
    return ()=>{clearTimeout(timer);active.current?.abort()}
  },[])
  useEffect(()=>{
    const panel=body.current!
    const dialog=panel.closest('dialog')
    if(dialog) dialog.scrollTop=0
    panel.querySelector<HTMLElement>('input:not([hidden]),textarea:not(.pc-json),[data-initial]')?.focus({preventScroll:true})
  },[screen])

  return <Overlay title="插件中心" close={close}>
    <div ref={body} className="plugin-center">
      {screen!=='browse' && <button className="pc-back" disabled={busy} aria-label="返回插件中心" onClick={()=>show('browse')}>
        <ChevronLeft size={16}/>{headings[screen]}
      </button>}
      {screen==='browse' && <>
        <p>把常用需求保存为工作流插件。在输入框键入 <code>/命令 参数</code> 即可使用。</p>
        <div className="pc-start">
          <button data-initial onClick={()=>show('author')}><MessageSquareText/>对话创作</button>
          <button onClick={()=>{setUrl('');show('install')}}><Upload/>导入插件</button>
        </div>
        <h3><Puzzle/>已安装 <small>{items.length}</small></h3>
        {status && <small className="pc-success" role="status">{status}</small>}
        {!items.length && <p className="pc-empty">本机还没有插件。试试下方精选，或输入「/插件 你的想法」创作。</p>}
        {items.map(item=><PluginCard key={item.plugin.command} item={item} change={change}
          edit={()=>review(json(item.plugin),'本机 · /'+item.plugin.command)}
          use={()=>{select({command:item.plugin.command,value:''});show('use')}}/>)}
        <h3><Globe2/>在线精选</h3>
        <div className="plugin-featured">{catalog.map(item=>
          <button key={item.url} onClick={()=>{setUrl(item.url);show('install')}}>
            <span>{item.name}<small>{item.detail}</small></span><ChevronRight size={16}/>
          </button>)}</div>
        <a href="https://github.com/qinains/AtomsDev/blob/main/docs/workflow-plugins.md"
          target="_blank" rel="noopener noreferrer">工作流插件指南<ArrowUpRight size={14}/></a>
      </>}
      {screen==='author' && <>
        <label className="pc-field">插件需求
          <textarea value={prompt} rows={4} disabled={busy} maxLength={4000} onChange={e=>describe(e.target.value)}
            placeholder="例如：收集产品名称和目标人群，生成一份可以反复使用的发布页需求。"/>
        </label>
        <p>只将这段描述发给 {app.model}，不包含项目与附件。生成会消耗额度，确认安装前可编辑。</p>
        {!busy && <button className="primary pc-submit" disabled={!prompt.trim()} onClick={author}>
          <Sparkles size={16}/>生成插件</button>}
      </>}
      {screen==='install' && <>
        <label className="pc-field">插件链接
          <textarea value={url} rows={2} placeholder="https://raw.githubusercontent.com/…" disabled={busy}
            autoCapitalize="off" spellCheck={false} onChange={e=>setUrl(e.target.value)}/>
        </label>
        <p>仅支持本站 /plugins/ 下的精选 JSON 和 raw.githubusercontent.com 的 HTTPS 原始 JSON 链接。请确认来源，点击后浏览器才会读取。</p>
        {!busy && <>
          <button className="primary pc-submit" disabled={!url.trim()} onClick={()=>load(url.trim(),
            async signal=>json(await fetchPlugin(url.trim(),signal)))}><Globe2 size={16}/>读取插件</button>
          <h3>或使用本地 JSON</h3>
          <div className="pc-start">
            <button onClick={()=>review(json(starter),'手写 JSON')}><PencilLine/>手写 JSON</button>
            <button onClick={()=>file.current?.click()}><FileJson/>选择文件</button>
          </div>
          <input type="file" ref={file} hidden accept=".json,application/json" onChange={e=>{
            const selected=e.target.files?.[0]
            e.target.value=''
            if(!selected) return
            if(selected.size>32*1024) return warn('插件 JSON 文件不能超过 32 KiB。')
            void load(selected.name,()=>selected.text())
          }}/>
        </>}
      </>}
      {screen==='review' && <Review {...candidate} items={items} save={install}/>}
      {screen==='use' && (chosen?.enabled?
        <UsePlugin app={app} plugin={chosen.plugin} value={intent.value} close={close}/>
        :<div className="pc-notice"><PackageOpen size={18}/><span>/{intent.command} {chosen?'已停用，请先启用。':'尚未安装，请先导入插件。'}</span></div>)}
      {busy && <div className="pc-busy" role="status">
        <LoaderCircle className="spin" size={16}/>{screen==='author'?'正在生成插件…':'正在读取插件…'}
        <button className="secondary" onClick={cancel}>{screen==='author'?'取消生成':'取消读取'}</button>
      </div>}
      {error && <div role="alert">{error}</div>}
    </div>
  </Overlay>
}
