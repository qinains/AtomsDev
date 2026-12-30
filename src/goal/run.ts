import type {AgentInput,AgentResult,Files,GoalCheck,GoalFinding,GoalProgress} from '../../shared.js'
import {validChecks,validFindings} from '../../shared/goal.js'

export interface GoalDraft {
  progress:GoalProgress
  candidate?:AgentResult
  suggestion?:string
}

export interface GoalHooks {
  signal:AbortSignal
  request:(goal?:AgentInput['goal'],files?:Files)=>Promise<AgentResult>
  verify:(files:Files,checks:GoalCheck[],signal:AbortSignal)=>Promise<GoalFinding[]>
  persist:(next:GoalDraft)=>Promise<void>
}

export const newGoal=():GoalDraft=>({progress:{phase:'planning',attempt:0,checks:[]}})

function outcome(findings:GoalFinding[],confirmed:number[]=[]):GoalProgress['phase'] {
  if(findings.some(f=>f.status==='fail')) return 'incomplete'
  return findings.some((f,i)=>f.status==='manual' && !confirmed.includes(i))?'review':'complete'
}

export function toggleConfirmation(goal:GoalProgress,index:number):GoalProgress {
  if(!goal.findings || goal.findings[index]?.status!=='manual') return goal
  const confirmations=new Set(goal.confirmed)
  if(!confirmations.delete(index)) confirmations.add(index)
  const confirmed=[...confirmations]
  return {...goal,confirmed,phase:outcome(goal.findings,confirmed)}
}

// The browser, not the model, owns transitions and the immutable test plan.
// Persist each candidate before exercising it and each run ID before billing.
export async function runGoal(start:GoalDraft,{signal,request,verify,persist}:GoalHooks):
  Promise<(AgentResult & {goal:GoalProgress}) | {pending:true;goal:GoalProgress}> {
  let draft=start
  const advance=async(next:GoalDraft)=>{
    signal.throwIfAborted()
    await persist(next)
    signal.throwIfAborted()
    draft=next
  }
  signal.throwIfAborted()
  if(draft.suggestion!==undefined) return {pending:true,goal:draft.progress}
  if(draft.progress.phase==='planning') {
    const {checks,goalSuggestion}=await request()
    if(!validChecks(checks)) throw Error('未获得可用的目标验收项。')
    const progress:GoalProgress={phase:'building',checks,attempt:1}
    if(goalSuggestion!==undefined) {
      if(typeof goalSuggestion!=='string' || !goalSuggestion.trim() || goalSuggestion.length>600) {
        throw Error('目标建议无效，请重试。')
      }
      await advance({progress,suggestion:goalSuggestion.trim()})
      return {pending:true,goal:progress}
    }
    await advance({progress})
  }
  const {checks}=draft.progress
  if(!validChecks(checks)) throw Error('目标验收项无效，请重新创建目标。')
  // Only a failed first pass can enter the second attempt.
  for(let turn=0;turn<2;turn++) {
    const {phase,attempt,previous}=draft.progress
    if(phase==='building' || phase==='repairing') {
      const repair=phase==='repairing'
      if(attempt!==(repair?2:1)) throw Error('目标检查点无效。')
      if(repair && (!draft.candidate || !validFindings(checks,previous) || !previous.some(f=>f.status==='fail'))) {
        throw Error('缺少目标修复依据。')
      }
      const candidate=repair ? await request({checks,findings:previous},draft.candidate!.files) : await request({checks})
      if(!Object.keys(candidate.files).length || candidate.proposal || candidate.checks) throw Error('未获得可验收的应用。')
      await advance({progress:{...draft.progress,phase:'checking'},candidate})
    }
    const {candidate}=draft
    if(draft.progress.phase!=='checking' || !candidate || (attempt!==1 && attempt!==2)) throw Error('目标检查点无效。')
    const findings=await verify(candidate.files,checks,signal)
    signal.throwIfAborted()
    if(!validFindings(checks,findings)) throw Error('浏览器验收结果不完整，请继续目标重新检查。')
    const failed=findings.some(f=>f.status==='fail')
    if(failed && attempt===1) {
      await advance({progress:{phase:'repairing',attempt:2,checks,previous:findings},candidate})
      continue
    }
    const status=outcome(findings)
    const goal:GoalProgress={...draft.progress,phase:status,findings}
    return {...candidate,goal,reply:failed
      ? '自动修复后仍有验收项未通过。已保存当前结果，请查看检查详情后继续修改。'
      : attempt===2?'已根据首轮结果修复，并在独立预览中重新检查全部自动验收项。':'已在独立预览中完成自动验收。'}
  }
  throw Error('目标已达到自动修复上限。')
}
