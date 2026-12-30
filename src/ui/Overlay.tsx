import { useLayoutEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { X } from 'lucide-react'

export function Overlay({children, title, close}: {children:ReactNode; title:string; close:()=>void}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{
    const dialog = ref.current!
    const trigger = document.activeElement
    dialog.showModal()
    dialog.querySelector<HTMLElement>('input:not([readonly]),[aria-pressed=true]')?.focus()
    return ()=>{
      dialog.close()
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({preventScroll:true})
    }
  },[])
  return <dialog ref={ref} aria-label={title} onCancel={close} onClick={e=>{if(e.target===ref.current) close()}}>
    <div className="dialog-card">
      <div className="dialog-top"><h2>{title}</h2><button className="icon" title="关闭" onClick={close}><X/></button></div>
      {children}
    </div>
  </dialog>
}
