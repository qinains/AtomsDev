import {test} from 'node:test'
import assert from 'node:assert/strict'
import type {GoalCheck,GoalFinding,GoalProgress} from '../../shared.js'
import {baseline,optionsForReview,review} from './regression.js'
import {delivery,needsAcknowledgement} from './delivery.js'

const check=(n:number):GoalCheck=>({title:'计数 '+n,steps:[{action:'visible',target:String(n)}]})
const pass:GoalFinding={status:'pass',detail:'已显示'}
const fail:GoalFinding={status:'fail',detail:'未显示'}
const goal:GoalProgress={
  attempt:2,phase:'incomplete',checks:[check(0),check(1),{title:'颜色',steps:[]}],
  findings:[pass,fail,{status:'manual',detail:'请检查'}],confirmed:[2],
}
const item={from:1,check:check(0)}
const signal=new AbortController().signal

test('delivery combines current and historical evidence, never trusting a completion label alone',()=>{
  const regression={items:[item],findings:[pass]}
  const complete:GoalProgress={...goal,phase:'complete',findings:[pass,pass,goal.findings![2]]}
  assert.equal(delivery({}),'unchecked')
  assert.equal(delivery({regression}),'historyOnly')
  assert.equal(delivery({goal:complete,regression}),'verified')
  assert.equal(delivery({goal:{...complete,confirmed:undefined}}),'review')
  assert.equal(delivery({goal:{...goal,phase:'complete'},regression}),'failed')
  assert.equal(delivery({goal:complete,regression:{...regression,findings:[fail]}}),'regressed')
  assert.equal(delivery({goal:complete,regression:{items:[item]}}),'interrupted')
  assert.equal(delivery({goal:{...complete,findings:[pass]}}),'interrupted')
  assert.equal(delivery({regression:{items:[item,{from:1,check:goal.checks[2]}],findings:[pass,goal.findings![2]]}}),'interrupted')
  assert.ok(needsAcknowledgement('review'))
  assert.ok(!needsAcknowledgement('historyOnly'))
})

test('only proven automatic checks become a baseline, even if a human confirmed the others',()=>{
  assert.deepEqual(baseline({},1),[])
  assert.deepEqual(baseline({goal},1),[item])
  assert.deepEqual(baseline({goal,watch:[]},1),[])
  assert.deepEqual(baseline({goal:{...goal,findings:[]}},1),[])
})

test('retain failures across revisions, deduplicate identical steps and allow changing the five pinned checks',()=>{
  const regression={items:[item],findings:[fail]}
  const next={regression,goal:{...goal,checks:[{title:'改名',steps:[{target:'0',action:'visible' as const}]},check(1),check(2),check(3),check(4)],
    findings:Array(5).fill(pass)}}
  assert.deepEqual(baseline(next,2),[item,...[1,2,3,4].map(n=>({from:2,check:check(n)}))])
  next.goal.checks[0]=check(5)
  assert.equal(optionsForReview(next,2).length,6)
  assert.equal(baseline(next,2).length,5)
  assert.deepEqual(baseline({...next,watch:[5,5,0,47]},2),[item,{from:2,check:check(4)}])
  assert.equal(baseline({...next,watch:[0,1,2,3,4,5]},2).length,5)
})

test('local replay distinguishes a regression from an interrupted or unusable verification',async()=>{
  const files={'index.html':'<p>1</p>'}
  const items=[item]
  assert.deepEqual(await review({files},items,signal,async(f,checks,s)=>{
    assert.equal(f,files)
    assert.deepEqual(checks,[item.check])
    assert.equal(s,signal)
    return [fail]
  }),{items,findings:[fail]})
  assert.deepEqual(await review({files},items,signal,async()=>[]),{items})
  assert.deepEqual(await review({files},items,signal,async()=>{throw Error('offline')}),{items})
  assert.deepEqual(await review({files},items,AbortSignal.abort(),async()=>[pass]),{items})
})
