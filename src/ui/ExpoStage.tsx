import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { BatteryFull, LoaderCircle, Signal, Smartphone, Wifi } from 'lucide-react'
import { Mark } from './Art'
import './expo.css'

interface ExpoStageProps {
  phone:boolean
  width:string
  code:boolean
  pending:boolean
  heading:string
  status:string
  children?:ReactNode
}

export function ExpoStage({phone,width,code,pending,heading,status,children}:ExpoStageProps) {
  const device = useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{
    if (!phone) return
    const frame = device.current!
    const area = frame.parentElement!
    // Scale the entire device, not the app's logical viewport or its breakpoints.
    const fit = ()=>{
      if (!area.clientHeight) return
      const scale = Math.min(1, area.clientWidth / frame.offsetWidth, area.clientHeight / frame.offsetHeight)
      frame.style.transform = `scale(${scale})`
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(area)
    return ()=>{
      observer.disconnect()
      frame.style.transform = ''
    }
  },[phone])
  return <div className={'stage expo-stage'+(phone?' phone':'')} hidden={code}>
    <div className="expo-caption">
      <span><Smartphone size={15}/>手机应用 · 网页预览</span>
      {children && pending && <span role="status"><LoaderCircle className="spin" size={13}/>{heading}</span>}
    </div>
    <div className="expo-display">
      <div ref={device} className="frame" style={{width}}>
        {phone && <div className="expo-status" aria-hidden="true">
          <strong>9:41</strong><Signal/><Wifi/><BatteryFull/>
        </div>}
        {children || <div className="expo-skeleton" aria-busy={pending}>
          <div className="expo-lines" aria-hidden="true">
            <div className="expo-line"><i/><b/><b/></div>
            <div className="expo-hero"/>
          </div>
          <div className="expo-progress" role="status">
            <div className={pending?'building':''}><Mark/></div>
            <strong>{heading}</strong><span>{status}</span>
          </div>
          <div className="expo-lines" aria-hidden="true">
            {[0,1,2].map(n=><div key={n} className="expo-line"><i/><b/><b/></div>)}
          </div>
        </div>}
      </div>
    </div>
  </div>
}
