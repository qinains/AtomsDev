import { useLayoutEffect, useRef, useState } from 'react'
import type { ClipboardEvent, DragEvent } from 'react'
import { FileText, LoaderCircle, Paperclip, X } from 'lucide-react'
import type { AppProps, Attachment } from '../contract'
import { accept, attachmentError, readAttachment } from '../attachments'
import { Overlay } from './Overlay'

function PreviewAttachment({file,close}:{file:Attachment;close:()=>void}) {
  return <Overlay title="附件预览" close={close}>
    <strong className="attachment-name">{file.name}</strong>
    {file.kind==='image' ? <img className="attachment-image" alt={file.name} src={file.dataURL}/> :
      <>
        <p>已解析 {file.text.length.toLocaleString()} 个字符{file.truncated?' · 原文过长，已截断，仅发送以下内容':''}</p>
        <pre className="attachment-text">{file.text}</pre>
      </>}
  </Overlay>
}

export function useAttachments(app:AppProps) {
  const {attachments:items, setAttachments, project, providers, providerId} = app
  const running=Boolean(app.run)
  const input=useRef<HTMLInputElement>(null)
  const active=useRef<symbol|null>(null)
  const [reading,parse]=useState(false)
  const [dragging,drag]=useState(false)
  const [error,warn]=useState('')
  const [view,preview]=useState<Attachment|null>(null)
  const hasImages=items.some(file=>file.kind==='image')
  let incompatible=''
  if (hasImages && !providers.some(p=>p.id===providerId && p.vision)) {
    incompatible=providers.some(p=>p.vision)
      ? '当前模型不支持图片，请切换到可识图的模型或移除图片。'
      : '尚未启用识图模型，请移除图片后再发送。'
  }

  useLayoutEffect(()=>{
    parse(false)
    drag(false)
    preview(null)
    warn('')
    // File readers can complete after a project switch or a new turn.
    return ()=>{active.current=null}
  },[project?.id,running])

  const add=async(files:File[])=>{
    if (running || active.current || !files.length) return
    const token=Symbol()
    active.current=token
    warn('')
    parse(true)
    try {
      if(items.length+files.length>4) throw Error('最多添加 4 份附件。')
      const next=[...items]
      for(const file of files) {
        const attachment=await readAttachment(file)
        if(active.current!==token) return
        next.push(attachment)
        const reason=attachmentError(next)
        if(reason) throw Error(reason)
      }
      setAttachments(next)
    } catch (e) {
      if(active.current===token) warn(e instanceof Error?e.message:'附件解析失败，请重新选择。')
    } finally {
      if(active.current===token) {
        active.current=null
        parse(false)
      }
    }
  }

  const handlers={
    onDragOver(e:DragEvent<HTMLFormElement>) {
      if(!e.dataTransfer.types.includes('Files')) return
      e.preventDefault()
      e.dataTransfer.dropEffect=running||reading?'none':'copy'
      drag(!running&&!reading)
    },
    onDragLeave(e:DragEvent<HTMLFormElement>) {
      if(!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) drag(false)
    },
    onDrop(e:DragEvent<HTMLFormElement>) {
      drag(false)
      if(!e.dataTransfer.files.length) return
      e.preventDefault()
      void add(Array.from(e.dataTransfer.files))
    },
    onPaste(e:ClipboardEvent<HTMLFormElement>) {
      if(!e.clipboardData.files.length) return
      e.preventDefault()
      void add(Array.from(e.clipboardData.files))
    },
  }

  const button=<>
    <input type="file" aria-label="选择文件" hidden multiple accept={accept} ref={input}
      disabled={running||reading} onChange={e=>{
        const files=Array.from(e.target.files??[])
        e.target.value=''
        void add(files)
      }}/>
    <button type="button" className="icon attach" title="添加附件" aria-label="添加附件"
      aria-description="支持选择或拖入文档、粘贴图片，最多 4 份，含 2 张图片。"
      disabled={running||reading||items.length>=4} onClick={()=>input.current?.click()}><Paperclip/></button>
  </>

  const tray=<>
    {dragging && <div className="drop-layer"><Paperclip size={18}/>松开以添加附件</div>}
    {items.length>0 && <div className="attachment-tray">
      {items.map((file,i)=><div className="attachment-chip" key={i}>
        <button type="button" className="attachment-view" aria-label={'预览 '+file.name}
          title={file.name} onClick={()=>preview(file)}>
          {file.kind==='image'?<img src={file.dataURL} alt=""/>:<FileText size={17}/>}
          <span>{file.name}</span>
          {file.kind==='text' && file.truncated && <small>已截断</small>}
        </button>
        <button type="button" className="icon" title="移除附件" aria-label={'移除 '+file.name}
          disabled={reading||running} onClick={()=>{
            warn('')
            setAttachments(items.filter((_,index)=>index!==i))
          }}><X/></button>
      </div>)}
    </div>}
    {reading && <div className="attachment-status" role="status"><LoaderCircle size={14} className="spin"/>正在解析附件…</div>}
    {error && <div className="attachment-error" role="alert">
      <span>{error}</span><button type="button" className="icon" title="关闭附件提示" onClick={()=>warn('')}><X/></button>
    </div>}
    {incompatible && <div className="attachment-error" role="status">{incompatible}</div>}
    {items.length>0 && <small className="attachment-notice">发送时，附件内容将提供给所选模型。{app.error?'刷新后重试需重新添加附件。':!app.draft.trim() && '请填写文字需求。'}</small>}
  </>

  return {
    handlers, button, tray, hasImages,
    blocked:reading||Boolean(error||incompatible),
    dialog:view && <PreviewAttachment file={view} close={()=>preview(null)}/>,
  }
}
