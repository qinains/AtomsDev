import {test} from 'node:test'
import assert from 'node:assert/strict'
import type {AgentResult, GoalCheck, GoalFinding} from '../../shared.js'
import {newGoal,runGoal,toggleConfirmation,type GoalDraft,type GoalHooks} from './run.js'
import {goalCommand,approvedGoal} from './command.js'

const checks:GoalCheck[]=[
  {title:'可以加一',steps:[{action:'click',target:'加一'},{action:'visible',target:'1'}]},
  {title:'配色是否合适',steps:[]},
]
const proposal:AgentResult={files:{},reply:'',state:null,checks}
const built:AgentResult={files:{'index.html':'<p>第一轮</p>'},reply:'代码就绪',state:{stage:1}}
const fixed:AgentResult={files:{'index.html':'<p>第二轮</p>'},reply:'修改就绪',state:{stage:2}}
const fail:GoalFinding={status:'fail',detail:'第 1 步未找到按钮'}
const pass:GoalFinding={status:'pass',detail:'显示 1'}
const manual:GoalFinding={status:'manual',detail:'待确认'}

function fixture(results:AgentResult[],reports:GoalFinding[][]) {
  const calls:Parameters<GoalHooks['request']>[]=[]
  const writes:GoalDraft[]=[]
  const checksRun:GoalCheck[][]=[]
  const controller=new AbortController()
  const hooks:GoalHooks={
    signal:controller.signal,
    async request(...args) {
      calls.push(args)
      assert.ok(results.length)
      return results.shift()!
    },
    async verify(_,items) {
      checksRun.push(items)
      assert.ok(reports.length)
      return reports.shift()!
    },
    async persist(draft){writes.push(draft)},
  }
  return {calls,writes,checksRun,hooks,controller}
}

test('only an explicit goal command overrides the chosen mode and it preserves multi-line requests',()=>{
  assert.equal(goalCommand(' /goal '),'')
  assert.equal(goalCommand('/目标  做个计数器\n按一下加一 '),'做个计数器\n按一下加一')
  assert.equal(goalCommand('/goal Make an app'),'Make an app')
  for(const text of ['试试 /goal','/goal.json','/goal/page','/goal-extra 参数','/目标管理']) {
    assert.equal(goalCommand(text),null)
  }
  assert.equal(approvedGoal('原意','具体建议'),'原意\n\n已确认的目标：具体建议')
  assert.equal(approvedGoal('x'.repeat(3999),'完整建议'),'完整建议')
})

test('a suggested goal checkpoints before billing a build; approval keeps the exact proposed checks',async()=>{
  const suggestion='做一个计数器，点加一后数值从 0 变成 1。'
  const f=fixture([{...proposal,goalSuggestion:suggestion}],[])
  const pending=await runGoal(newGoal(),f.hooks)
  assert.ok('pending' in pending)
  assert.equal(f.writes.length,1)
  assert.equal(f.writes[0].suggestion,suggestion)
  assert.deepEqual(f.writes[0].progress,{phase:'building',checks,attempt:1})
  const blocked=await runGoal(f.writes[0],f.hooks)
  assert.ok('pending' in blocked)
  assert.deepEqual(f.calls,[[]])
  assert.deepEqual(f.checksRun,[])
  const g=fixture([built],[[pass,manual]])
  const result=await runGoal({progress:f.writes[0].progress},g.hooks)
  assert.deepEqual(g.calls,[[{checks}]])
  assert.equal(result.goal.phase,'review')
})

test('malformed suggestions must not start a build or present an invalid checkpoint',async()=>{
  for(const goalSuggestion of ['  ','x'.repeat(601),null,42]){
    const f=fixture([{...proposal,goalSuggestion} as AgentResult],[])
    await assert.rejects(runGoal(newGoal(),f.hooks),/目标/)
    assert.equal(f.calls.length,1)
    assert.deepEqual(f.writes,[])
  }
})

test('goal freezes criteria, uses only the candidate as repair input and rechecks every criterion',async()=>{
  const f=fixture([proposal,built,fixed],[[fail,manual],[pass,manual]])
  const result=await runGoal(newGoal(),f.hooks)
  assert.ok(!('pending' in result))
  assert.deepEqual(f.calls, [[],[{checks}],[{checks,findings:[fail,manual]},built.files]])
  assert.deepEqual(f.checksRun,[checks,checks])
  assert.deepEqual(f.writes.map(d=>d.progress.phase),['building','checking','repairing','checking'])
  assert.deepEqual(result.files,fixed.files)
  assert.deepEqual(result.state,fixed.state)
  assert.deepEqual(result.goal,{phase:'review',checks,attempt:2,findings:[pass,manual],previous:[fail,manual]})
})

test('all automatic checks passing finishes without a repair; failing twice is not success',async()=>{
  const f=fixture([{...proposal,checks:checks.slice(0,1)},built],[[pass]])
  const result=await runGoal(newGoal(),f.hooks)
  assert.equal(result.goal.phase,'complete')
  assert.equal(result.goal.attempt,1)
  assert.equal(f.calls.length,2)
  const g=fixture([proposal,built,fixed],[[fail,manual],[fail,manual]])
  const pending=await runGoal(newGoal(),g.hooks)
  assert.ok(!('pending' in pending))
  assert.equal(pending.goal.phase,'incomplete')
  assert.equal(g.calls.length,3)
  assert.notEqual(pending.reply,fixed.reply)
})

test('resume at a persisted candidate reruns only the local check; resume repair skips planning and build',async()=>{
  const f=fixture([proposal,built,fixed],[[fail,manual],[pass,manual]])
  await runGoal(newGoal(),f.hooks)
  const g=fixture([],[[pass,manual]])
  assert.equal((await runGoal(f.writes[3],g.hooks)).goal.phase,'review')
  assert.equal(g.calls.length,0)
  const h=fixture([fixed],[[pass,manual]])
  await runGoal(f.writes[2],h.hooks)
  assert.deepEqual(h.calls,[[{checks,findings:[fail,manual]},built.files]])
})

test('invalid plans and unverifiable reports do not silently pass or trigger paid repair',async()=>{
  for(const plan of [built,{...proposal,checks:[]},{...proposal,checks:[checks[1]]}]) {
    const f=fixture([plan],[])
    await assert.rejects(runGoal(newGoal(),f.hooks),/验收/)
    assert.equal(f.calls.length,1)
  }
  for(const report of [[],[pass],[pass,pass]]) {
    const f=fixture([proposal,built],[report])
    await assert.rejects(runGoal(newGoal(),f.hooks),/验收/)
    assert.equal(f.calls.length,2)
  }
})

test('abort or a lost checkpoint prevents advancing to the next model stage',async()=>{
  const f=fixture([proposal,built],[[fail,manual]])
  f.hooks.verify=async()=>{f.controller.abort();return [fail,manual]}
  await assert.rejects(runGoal(newGoal(),f.hooks),{name:'AbortError'})
  assert.equal(f.calls.length,2)
  const g=fixture([proposal],[])
  g.hooks.persist=async()=>{throw Error('conflicting tab')}
  await assert.rejects(runGoal(newGoal(),g.hooks),/conflicting tab/)
  assert.equal(g.calls.length,1)
})

test('reject corrupt checkpoints before issuing a paid request or exercising an invalid candidate',async()=>{
  const invalid:GoalDraft[]=[
    {progress:{phase:'building',checks:[],attempt:1}},
    {progress:{phase:'building',checks,attempt:2}},
    {progress:{phase:'checking',checks,attempt:1}},
    {progress:{phase:'checking',checks,attempt:0},candidate:built},
    {progress:{phase:'repairing',checks,attempt:2},candidate:built},
    {progress:{phase:'repairing',checks,attempt:1,previous:[fail,manual]},candidate:built},
    {progress:{phase:'repairing',checks,attempt:2,previous:[pass,manual]},candidate:built},
    {progress:{phase:'repairing',checks,attempt:2,previous:[fail]},candidate:built},
  ]
  for(const draft of invalid) {
    const f=fixture([],[])
    await assert.rejects(runGoal(draft,f.hooks),/目标/)
    assert.deepEqual([f.calls,f.checksRun,f.writes],[[],[],[]])
  }
})

test('a planner response cannot masquerade as an application during build',async()=>{
  for(const candidate of [proposal,{...built,checks},{...built,proposal:'not code'}]) {
    const f=fixture([proposal,candidate],[])
    await assert.rejects(runGoal(newGoal(),f.hooks),/未获得可验收的应用/)
    assert.deepEqual(f.writes.map(d=>d.progress.phase),['building'])
    assert.equal(f.checksRun.length,0)
  }
})

test('manual sign-off is reversible, does not alter automatic evidence and cannot override a failure',async()=>{
  const f=fixture([proposal,built],[[pass,manual]])
  const {goal}=await runGoal(newGoal(),f.hooks)
  assert.equal(toggleConfirmation(goal,0),goal)
  assert.equal(toggleConfirmation(goal,10),goal)
  const confirmed=toggleConfirmation(goal,1)
  assert.equal(confirmed.phase,'complete')
  assert.deepEqual(confirmed.confirmed,[1])
  assert.deepEqual(confirmed.findings,[pass,manual])
  assert.equal(goal.phase,'review')
  assert.equal(toggleConfirmation(confirmed,1).phase,'review')
  assert.equal(toggleConfirmation({...goal,phase:'incomplete',findings:[fail,manual]},1).phase,'incomplete')
})
