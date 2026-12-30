import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Check, Clock3, Copy, Globe2, Link2, LoaderCircle, Unlink2 } from 'lucide-react'
import type { AppProps, ShareLink } from '../contract'
import { when } from './Composer'

function Published({link, version, busy, revoke}: {
  link:ShareLink
  version:number
  busy:boolean
  revoke:()=>Promise<void>
}) {
  const field = useRef<HTMLInputElement>(null)
  const [copied, setCopied] = useState(false)
  const [manual, setManual] = useState(false)
  const [confirm, setConfirm] = useState(false)
  useEffect(()=>{
    if (!copied) return
    const timeout = setTimeout(()=>setCopied(false),2200)
    return ()=>clearTimeout(timeout)
  },[copied])

  const copy = async()=>{
    try {
      await navigator.clipboard.writeText(link.url)
      setManual(false)
      setCopied(true)
    } catch {
      field.current?.focus()
      field.current?.select()
      setManual(true)
    }
  }

  return <section className="published">
    <div className="share-heading">
      <strong>V{version}</strong>
      <small><Clock3 size={13}/>{when(link.expiresAt)} 到期</small>
      <a href={link.url} target="_blank" rel="noopener noreferrer">打开<ArrowUpRight size={14}/></a>
    </div>
    <div className="share-address">
      <input ref={field} readOnly aria-label={'V'+version+' 分享链接'} value={link.url} onClick={e=>e.currentTarget.select()}/>
      <button disabled={busy} className="primary dark" onClick={copy} aria-live="polite">
        {copied?<Check size={16}/>:<Copy size={16}/>}{copied?'已复制':'复制链接'}
      </button>
    </div>
    {manual && <small role="status">链接已选中，请手动复制。</small>}
    {confirm ? <div className="revoke-row">
      <span>撤销后，此链接将无法再访问。</span>
      <button disabled={busy} className="text-button" onClick={()=>setConfirm(false)}>取消</button>
      <button disabled={busy} className="text-button revoke" onClick={revoke}>确认撤销</button>
    </div> : <button disabled={busy} className="revoke" onClick={()=>setConfirm(true)}><Unlink2 size={14}/>撤销链接</button>}
  </section>
}

export function SharePanel({app}:{app:AppProps}) {
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [status, report] = useState('')
  const live = app.shares.filter(s=>s.expiresAt>Date.now())
  const active = live.find(s=>s.versionId===app.current?.id)
  const previous = live.filter(s=>s.id!==active?.id)
  const versions = app.project?.versions ?? []

  const versionOf = (link:ShareLink)=>versions.findIndex(v=>v.id===link.versionId)+1
  const update = async(link?:ShareLink)=>{
    fail('')
    report('')
    setBusy(true)
    try {
      if(link) {
        await app.revoke(link.id)
        report('V'+versionOf(link)+' 的分享链接已撤销。')
      } else {
        await app.publish()
        report('链接已创建，复制后即可分享。')
      }
    } catch(e) {
      fail(e instanceof Error ? e.message : '操作未完成，请重试。')
    } finally { setBusy(false) }
  }
  const linkRow=(link:ShareLink)=><Published key={link.id} link={link}
    version={versionOf(link)}
    busy={busy} revoke={()=>update(link)}/>

  return <div className="share-panel">
    <div className="share-summary"><Globe2 size={21}/><strong>持有链接的任何人都能访问</strong></div>
    <p>分享的是只读快照，有效期 14 天。访客可体验应用、复制源码，无法修改原项目。后续修改不会同步到已分享的版本。</p>
    <p>仅公开应用名称和源码，不含对话、历史版本和本机运行数据。</p>
    {active ? linkRow(active) : <>
      <div className="share-project">
        <small>当前版本 V{versions.length} · 公开名称</small>
        <strong>{app.shareName}</strong>
      </div>
      <button disabled={busy} className="primary create-link" onClick={()=>update()}>
        {busy?<LoaderCircle className="spin"/>:<Link2/>}创建分享链接
      </button>
    </>}
    {error && <div role="alert" className="problem">{error}</div>}
    {status && <small role="status" className="share-success">{status}</small>}
    {previous.length>0 && <><h3>已分享的历史版本</h3>{previous.map(linkRow)}</>}
  </div>
}
