import {CircleCheck, CircleX, History, ShieldCheck} from 'lucide-react'
import {goalLimits} from '../../shared/goal'
import type {AppProps,Version} from '../contract'
import {optionsForReview} from '../goal/regression'
import {instruction} from './GoalReport'

export function RegressionReport({version,number,app}:{version:Version;number:number;app:AppProps}) {
  const {regression,watch}=version
  const current=app.current?.id===version.id
  const editable=current && !app.run && !app.pausedGoal && !app.budget && !app.proposal
  const items=current?optionsForReview(version,number):[]
  const selected=watch??items.slice(0,goalLimits.checks).map((_,i)=>i)
  const failures=regression?.items.filter((_,i)=>regression.findings?.[i].status==='fail')??[]
  const summary=!regression?.findings?'未完成':failures.length?failures.length+' 项未通过':regression.items.length+' 项通过'
  function suggest() {
    const steps=failures.map(({from,check})=>'V'+from+' · '+check.title+'：'+check.steps.map(instruction).join(' → '))
    app.setMode('build')
    app.setDraft(('请修复以下历史功能，保留本版其他改动：\n'+steps.join('\n')).slice(0,4000))
    document.getElementById('idea')?.focus()
  }
  return <>
    {regression && <section className="regression" aria-label="历史验收">
      <details open={current && !!failures.length}>
        <summary className={!regression.findings?'':failures.length?'lost':'passed'}>
          <History size={15}/>历史验收 · {summary}
        </summary>
        {!regression.findings && <p>检查中断，代码已保存。下次修改仍会复验。</p>}
        {regression.items.map(({from,check},i)=>{
          const result=regression.findings?.[i]
          return <div key={i}>
            {result?.status==='pass'?<CircleCheck size={14} className="passed"/>:
              result && <CircleX size={14} className="lost"/>}
            V{from} · {check.title}
            <p>{check.steps.map(instruction).join(' → ')}</p>
            {result && <p className={result.status==='fail'?'lost':''}>{result.detail}</p>}
          </div>
        })}
        {editable && failures.length>0 && <button type="button" className="text-button" disabled={!!app.draft}
          title={app.draft?'请先处理当前草稿':'仅填入，不会自动发送'} onClick={suggest}>填入修复建议</button>}
      </details>
    </section>}
    {editable && items.length>0 && <div role="group" aria-label="持续验收设置" className="watch-checks">
      <details>
        <summary><ShieldCheck size={15}/>后续自动复验 {selected.length} 项</summary>
        <p>每次修改后在独立预览中检查，不消耗模型额度。最多保留 {goalLimits.checks} 项，取消勾选后从下一版移除。</p>
        {items.map(({from,check},i)=>{
          const on=selected.includes(i)
          return <label key={i}>
            <input type="checkbox" checked={on} disabled={!on && selected.length>=goalLimits.checks}
              onChange={()=>app.watchChecks(version.id,on?selected.filter(j=>i!==j):[...selected,i])}/>
            V{from} · {check.title}
          </label>
        })}
      </details>
    </div>}
  </>
}
