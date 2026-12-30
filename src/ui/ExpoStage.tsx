import type { ReactNode } from 'react'
import { LoaderCircle, Smartphone } from 'lucide-react'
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
  return <div className={'stage expo-stage'+(phone?' phone':'')} hidden={code}>
    <div className="expo-caption">
      <span><Smartphone size={15}/>Expo · Web 预览</span>
      {children && pending && <span role="status"><LoaderCircle className="spin" size={13}/>{heading}</span>}
    </div>
    <div className="frame" style={{width}}>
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
}
