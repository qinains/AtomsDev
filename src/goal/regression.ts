import type {Files,GoalCheck,GoalFinding,GoalProgress} from '../../shared.js'
import {goalLimits,validChecks,validFindings} from '../../shared/goal.js'

export type WatchItem={from:number;check:GoalCheck}
export type Regression={items:WatchItem[];findings?:GoalFinding[]}
type Evidence={goal?:GoalProgress;regression?:Regression;watch?:number[]}

// Keep the last proven contract even if the latest edit broke it. Never
// promote a manual sign-off or a test that has never passed in the browser.
export function optionsForReview({goal,regression}:Evidence,version:number) {
  const items=[...regression?.items??[]]
  if(goal && validChecks(goal.checks) && validFindings(goal.checks,goal.findings)) {
    goal.checks.forEach((check,index)=>{
      if(goal.findings![index].status==='pass') items.push({from:version,check})
    })
  }
  const seen=new Set<string>()
  return items.filter(({check})=>{
    const key=JSON.stringify(check.steps.map(({action,target,value})=>[action,target,value]))
    if(seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function baseline(version:Evidence,number:number) {
  return optionsForReview(version,number)
    .filter((_,i)=>!version.watch || version.watch.includes(i))
    .slice(0,goalLimits.checks)
}

type Verify=(files:Files,checks:GoalCheck[],signal:AbortSignal)=>Promise<GoalFinding[]>

export async function review({files}:{files:Files},items:WatchItem[],signal:AbortSignal,verify:Verify):Promise<Regression> {
  const checks=items.map(item=>item.check)
  try {
    signal.throwIfAborted()
    const findings=await verify(files,checks,signal)
    if(!signal.aborted && validFindings(checks,findings)) return {items,findings}
  } catch {
    // A stopped check or unavailable renderer isn't a failed feature, and
    // never warrants throwing away the already paid-for candidate.
  }
  return {items}
}
