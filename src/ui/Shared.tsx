import { useState } from 'react'
import { CopyPlus, LoaderCircle, Unlink2, X } from 'lucide-react'
import type { SharedProps } from '../contract'
import { Preview } from '../preview'
import { Mark } from './Art'
import { when } from './Composer'
import '@fontsource-variable/manrope'
import './styles.css'

export default function Shared({id,snapshot,error,home,remix}:SharedProps) {
  const [busy, setBusy] = useState(false)
  const [warning, setWarning] = useState('')
  const duplicate = async()=>{
    setBusy(true)
    setWarning('')
    try { await remix() }
    catch (e) { setWarning(e instanceof Error ? e.message : '复制失败，请稍后重试。') }
    finally { setBusy(false) }
  }
  return <div className="shared-app">
    <header className="top">
      <button className="wordmark" onClick={home} title="前往 AtomsDev" aria-label="前往 AtomsDev"><Mark/><span>AtomsDev</span></button>
      {snapshot && <>
        <span className="divider">/</span>
        <h1 title={snapshot.name}>{snapshot.name}</h1>
        <small>应用快照 · {when(snapshot.expiresAt)} 到期</small>
        <button className="primary" onClick={duplicate} disabled={busy} title="复制到我的工作区">
          {busy?<LoaderCircle size={16} className="spin"/>:<CopyPlus size={16}/>}创建副本
        </button>
      </>}
    </header>
    {warning && <div role="alert" className="problem"><span>{warning}</span>
      <button className="icon" title="关闭提示" onClick={()=>setWarning('')}><X/></button>
    </div>}
    <main>
      {error ? <div className="shared-empty" role="alert">
        <Unlink2 size={26}/><h1>无法打开分享链接</h1><p>{error}</p>
        <button className="primary dark" onClick={home}>前往 AtomsDev</button>
      </div> : snapshot ?
        <Preview projectId={'shared:'+id} files={snapshot.files} title={snapshot.name} onError={setWarning}/> :
        <div className="shared-empty" role="status"><LoaderCircle className="spin"/>正在载入应用…</div>}
    </main>
  </div>
}
