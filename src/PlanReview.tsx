import {useState} from 'react'
import {ChevronRight,ListChecks} from 'lucide-react'
import type {AppProps} from './contract'
import {Overlay} from './ui/Overlay'
import './plan.css'

export function PlanReview({app}:{app:AppProps}) {
  if(!app.proposal) return null
  return <Review app={app} proposal={app.proposal} key={app.project?.id+app.proposal}/>
}

function Review({app,proposal}:{app:AppProps;proposal:string}) {
  const [text,edit]=useState(proposal)
  const close=()=>app.review(false)
  const files=app.attachments.length
  return <>
    <button className="plan-review" type="button" onClick={()=>app.review(true)} aria-label="查看计划">
      <ListChecks size={19}/>
      <span><strong>计划已就绪</strong><small>{text.split('\n')[0]}</small></span>
      查看计划<ChevronRight size={14}/>
    </button>
    {app.reviewing && <Overlay title="确认构建计划" close={close}>
      <p>可直接修改下面的步骤。确认后才会生成代码，创建新版本。</p>
      <textarea className="plan-editor" value={text} onChange={e=>edit(e.target.value)}
        maxLength={2000} aria-label="编辑计划" rows={8}/>
      <small>{text.length} / 2,000 · {app.model}{files>0?' · 将再次发送 '+files+' 份附件':''}</small>
      {!app.draft.trim() && <p>请先填写构建需求。</p>}
      <div className="buttons">
        <button className="secondary" onClick={app.discardPlan}>放弃计划</button>
        <button className="primary" disabled={!text.trim() || !app.draft.trim()}
          onClick={()=>app.approvePlan(text.trim())}>按计划构建</button>
      </div>
    </Overlay>}
  </>
}
