import test from 'node:test'
import assert from 'node:assert/strict'
import {runGoal, type GoalDraft} from './run.js'

test('a stale storage adapter cannot loop repairs by restoring the first attempt on every write', async () => {
  const draft:GoalDraft = {
    progress:{phase:'checking', attempt:1, checks:[{title:'Title',steps:[{action:'visible',target:'Hello'}]}]},
    candidate:{files:{'index.html':'<p>Wrong</p>'},reply:'',state:null},
  }
  let verified = 0
  await assert.rejects(runGoal(draft,{
    signal:new AbortController().signal,
    async request(){assert.fail('A stale checkpoint must not authorize more requests')},
    async verify(){
      verified++
      assert.ok(verified<=2)
      return [{status:'fail',detail:'Missing title'}]
    },
    async persist(next){
      assert.equal(next.progress.phase,'repairing')
      Object.assign(next,structuredClone(draft))
    },
  }),/目标已达到自动修复上限/)
  assert.equal(verified,2)
})
