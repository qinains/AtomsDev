import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Check, Clock3, Copy, Eye, EyeOff, Globe2, Link2, LoaderCircle, LockKeyhole, Unlink2 } from 'lucide-react'
import type { AppProps, ShareLink } from '../contract'
import { delivery, deliveryLabels, needsAcknowledgement } from '../goal/delivery'
import { versionsOf, when } from './projectInfo'
import './share-display.css'

function ShareField({value,version,busy,secret=false}:{value:string;version:number;busy:boolean;secret?:boolean}) {
  const field = useRef<HTMLInputElement>(null)
  const [copied, setCopied] = useState(false)
  const [manual, setManual] = useState(false)
  const [visible, reveal] = useState(false)
  useEffect(()=>{
    if (!copied) return
    const timeout = setTimeout(()=>setCopied(false),2200)
    return ()=>clearTimeout(timeout)
  },[copied])

  const copy = async()=>{
    try {
      await navigator.clipboard.writeText(value)
      setManual(false)
      setCopied(true)
    } catch {
      if(secret) reveal(true)
      field.current?.focus()
      field.current?.select()
      setManual(true)
    }
  }

  return <>
    <div className="share-address">
      <div className="share-field">
        <input ref={field} readOnly aria-label={'V'+version+(secret?' 访问码':' 分享链接')} value={value}
          autoComplete="off" type={secret&&!visible?'password':'text'} onClick={e=>e.currentTarget.select()}/>
        {secret && <button className="icon" title={visible?'隐藏访问码':'查看访问码'} onClick={()=>reveal(!visible)}>
          {visible?<EyeOff/>:<Eye/>}
        </button>}
      </div>
      <button disabled={busy} className="primary dark" onClick={copy} aria-live="polite">
        {copied?<Check size={16}/>:<Copy size={16}/>}{copied?'已复制':secret?'复制访问码':'复制链接'}
      </button>
    </div>
    {manual && <small role="status">{secret?'访问码':'链接'}已选中，请手动复制。</small>}
  </>
}

function Published({link, version, busy, revoke}: {
  link:ShareLink
  version:number
  busy:boolean
  revoke:()=>Promise<void>
}) {
  const [confirm, setConfirm] = useState(false)
  return <section className="published">
    <div className="share-heading">
      <strong>V{version}</strong>
      <small><Clock3 size={13}/>{when(link.expiresAt)} 到期</small>
      <a href={link.url} target="_blank" rel="noopener noreferrer">打开<ArrowUpRight size={14}/></a>
    </div>
    <ShareField value={link.url} version={version} busy={busy}/>
    {link.code && <ShareField value={link.code} version={version} busy={busy} secret/>}
    {confirm ? <div className="revoke-row">
      <span>撤销后，此链接将无法再访问。</span>
      <button disabled={busy} className="text-button" onClick={()=>setConfirm(false)}>取消</button>
      <button disabled={busy} className="text-button revoke" onClick={revoke}>确认撤销</button>
    </div> : <button disabled={busy} className="revoke" onClick={()=>setConfirm(true)}><Unlink2 size={14}/>撤销链接</button>}
  </section>
}

export function SharePanel({app}:{app:AppProps}) {
  const verdict=delivery({goal:app.current?.goal,regression:app.current?.regression})
  const risk=needsAcknowledgement(verdict)
  const [accepted,setAccepted]=useState<string>()
  const acknowledgement=app.current?.id+':'+verdict
  const preference='atomsdev.share.hideHeader:'+app.project?.id
  const [hideHeader,setHideHeader]=useState(()=>{
    try {return localStorage.getItem(preference)==='1'} catch {return false}
  })
  const chooseLayout=(hidden:boolean)=>{
    setHideHeader(hidden)
    try {
      if(hidden) localStorage.setItem(preference,'1')
      else localStorage.removeItem(preference)
    } catch { /* The current dialog still works without local storage. */ }
  }
  const [busy, setBusy] = useState(false)
  const [requireCode,protect]=useState(false)
  const [error, fail] = useState('')
  const [status, report] = useState('')
  const live = app.shares.filter(s=>s.expiresAt>Date.now())
  const active = live.find(s=>s.versionId===app.current?.id)
  const protectedLink=active?Boolean(active.code):requireCode
  const previous = live.filter(s=>s.id!==active?.id)
  const versions = versionsOf(app.project)

  const versionOf = (link:ShareLink)=>versions.findIndex(v=>v.id===link.versionId)+1
  const update = async(link?:ShareLink)=>{
    fail('')
    report('')
    setBusy(true)
    try {
      if(link) {
        await app.revoke(link.id)
        if(link===active) protect(Boolean(link.code))
        report('V'+versionOf(link)+' 的分享链接已撤销。')
      } else {
        await app.publish(requireCode)
        setAccepted(undefined)
        report(requireCode?'链接已创建，请将链接和访问码分开发送。':'链接已创建，复制后即可分享。')
      }
    } catch(e) {
      fail(e instanceof Error ? e.message : '操作未完成，请重试。')
    } finally { setBusy(false) }
  }
  const linkRow=(link:ShareLink)=>{
    const url=new URL(link.url,location.origin)
    if(hideHeader) url.searchParams.set('hideHeader','1')
    else url.searchParams.delete('hideHeader')
    return <Published key={url.href} link={{...link,url:url.href}}
      version={versionOf(link)} busy={busy} revoke={()=>update(link)}/>
  }

  return <div className="share-panel">
    <div className="share-summary">
      {protectedLink?<LockKeyhole size={21}/>:<Globe2 size={21}/>}
      <strong>{protectedLink?'持有链接和访问码的人才能访问':'持有链接的任何人都能访问'}</strong>
    </div>
    <p>分享的是只读快照，有效期 14 天。访客可体验应用、复制源码，无法修改原项目。后续修改不会同步到已分享的版本。</p>
    <p>仅公开应用名称和源码，不含对话、历史版本和本机运行数据。</p>
    <label className="share-display">
      <span>需要访问码<small>{active?'如需更改访问权限，请撤销链接并重新创建。':'随机生成，仅在本机保存，请与链接分开发送。'}</small></span>
      <input type="checkbox" aria-label="需要访问码" checked={protectedLink} disabled={busy || Boolean(active)}
        onChange={e=>protect(e.target.checked)}/>
    </label>
    <label className="share-display">
      <span>隐藏顶部栏<small>隐藏顶部栏不等于保密。已发出的链接不受影响。</small></span>
      <input type="checkbox" aria-label="隐藏顶部栏" checked={hideHeader} onChange={e=>chooseLayout(e.target.checked)}/>
    </label>
    {active ? linkRow(active) : <>
      <div className="share-project">
        <small>当前版本 V{versions.length} · 公开名称</small>
        <strong>{app.shareName}</strong>
      </div>
      {risk ? <label className="share-display">
        <span>仍要分享此版本<small>{deliveryLabels[verdict]}，分享不会改变验收结果。</small></span>
        <input type="checkbox" aria-label="仍要分享此版本" checked={accepted===acknowledgement}
          disabled={busy} onChange={e=>setAccepted(e.target.checked?acknowledgement:undefined)}/>
      </label> : <p>{deliveryLabels[verdict]}</p>}
      <button disabled={busy || (risk && accepted!==acknowledgement)} className="primary create-link" onClick={()=>update()}>
        {busy?<LoaderCircle className="spin"/>:<Link2/>}创建分享链接
      </button>
    </>}
    {error && <div role="alert" className="problem">{error}</div>}
    {status && <small role="status" className="share-success">{status}</small>}
    {previous.length>0 && <><h3>已分享的历史版本</h3>{previous.map(linkRow)}</>}
  </div>
}
