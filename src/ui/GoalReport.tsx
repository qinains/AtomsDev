import { ChevronDown, CircleCheck, CircleDashed, CircleX, Eye, Target, UserCheck } from 'lucide-react'
import type { GoalFinding, GoalProgress, GoalStep } from '../../shared.js'
import './goal.css'

const headings={
  planning:'正在拆解验收项',
  building:'正在构建应用',
  checking:'正在自动验收',
  repairing:'正在修复未通过项',
  complete:'浏览器验收通过',
  review:'有项目待确认',
  incomplete:'验收未完成',
}

export function goalHeading(goal:GoalProgress) {
  if(goal.phase==='checking' && goal.attempt===2) return '正在复验'
  if(goal.phase==='complete' && goal.confirmed?.length) return '验收项已核对'
  if(goal.phase==='incomplete' && goal.findings?.some(f=>f.status==='fail')) return '仍有未通过项'
  return headings[goal.phase]
}

const results={
  pass:{label:'通过',Icon:CircleCheck},
  fail:{label:'未通过',Icon:CircleX},
  manual:{label:'待确认',Icon:Eye},
}

export function instruction(step:GoalStep) {
  switch(step.action) {
    case 'reload':return '刷新页面'
    case 'click':return '点击「'+step.target+'」'
    case 'fill':return '在「'+step.target+'」输入「'+(step.value??'')+'」'
    case 'visible':return '检查可见：「'+step.target+'」'
    case 'absent':return '检查不可见：「'+step.target+'」'
  }
}

function Finding({label,item}:{label:string;item:GoalFinding}) {
  return <div className="goal-finding">
    <strong className={item.status}>{label} · {item.status==='manual'?'需人工判断':results[item.status].label}</strong>
    <p>{item.detail}</p>
  </div>
}

interface ReportProps {
  goal:GoalProgress
  paused?:boolean
  proposed?:boolean
  confirm?:(index:number)=>void
}

export function GoalReport({goal,paused=false,proposed=false,confirm}:ReportProps) {
  const {checks,findings,previous,phase}=goal
  const passed=findings?.filter(item=>item.status==='pass').length??0
  return <section className="goal-progress" aria-label="目标验收">
    <div className="goal-heading" role="status">
      <Target size={17}/><strong>{proposed?'建议验收项':paused?'目标已暂停':goalHeading(goal)}</strong>
      {Boolean(checks.length) && <small>{findings?.length?'自动通过 '+passed+' 项':checks.length+' 项'}</small>}
    </div>
    {phase==='planning' && !checks.length && <p>将需求拆成可检查的操作和需要你确认的项目。</p>}
    {checks.map((check,index)=>{
      const current=findings?.[index]
      const initial=previous?.[index]
      const manual=current?.status==='manual'
      const confirmed=manual && goal.confirmed?.includes(index)
      const Icon=confirmed?UserCheck:current?results[current.status].Icon:CircleDashed
      const pending=!check.steps.length?'人工项':initial?'待复验':'待验收'
      return <div key={index} className="goal-item">
        <details className="goal-check">
          <summary className={confirmed?'confirmed':current?.status??'waiting'}>
            <Icon size={16}/><span>{check.title}</span>
            <small className="goal-outcome">{confirmed?'人工确认':current?results[current.status].label:pending}</small>
            <ChevronDown size={14}/>
          </summary>
          <div className="goal-detail">
            {check.steps.length?<ol>{check.steps.map((step,i)=><li key={i}>{instruction(step)}</li>)}</ol>
              :<p>需要人工判断，无自动操作。</p>}
            {initial && <Finding label="初验" item={initial}/>}
            {current && <Finding label={initial?'复验':'初验'} item={current}/>}
          </div>
        </details>
        {manual && confirm && <div className="goal-manual">
          <small>{confirmed?'已由你核对':'请自行核对效果'}</small>
          <button type="button" className="text-button" aria-description={check.title}
            onClick={()=>confirm(index)}>{confirmed?'撤销确认':'确认符合'}</button>
        </div>}
      </div>
    })}
    {Boolean(checks.length) && <p>{proposed?'展开查看拟定步骤。构建后在隔离浏览器中验收。':'仅检查隔离浏览器中的预览，不代表真机表现。'}</p>}
  </section>
}
