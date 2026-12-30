import assert from 'node:assert/strict'
import test from 'node:test'
import { WorkingHistory } from '../../server/agent/history.ts'
import { contextCases } from './context.mjs'
import { chromium } from 'playwright'
import { verifyInBrowser } from './runner.mjs'

const [task] = contextCases

test('the decision is only in folded history; automatic recall and passive memory are not evidence of retrieval', () => {
  const { files, state } = task.baseline
  const events = []
  const history = new WorkingHistory(state, e => events.push(e))
  const messages = history.messages('', task.prompt)
  assert.doesNotMatch(JSON.stringify({ files, messages }), /KX-47|B3-82/)
  assert.deepEqual(events, [])
  assert.match(history.manage({ action: 'search', query: '取件' }), /KX-47/)
  for (const actions of [[], ['recall'], ['memory'], ['rejected'], ['rollback']]) {
    assert.equal(task.accept([{ actions }]), false)
  }
  assert.equal(task.accept([{ actions: ['search', 'memory'] }]), true)
})

test('retrieval must produce the right result for both inputs, not just a visible constant', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const check = expression => verifyInBrowser(browser, {
    'index.html': '<button>东区</button><button>西区</button><output id="code"></output>',
    'app.js': 'document.querySelectorAll("button").forEach((b,i)=>b.onclick=()=>document.querySelector("output").textContent=' + expression + ')',
  }, task.verify)
  assert.equal(await check('["KX-47","B3-82"][i]'), null)
  assert.equal(await check('"KX-47"'), 'interaction')
})
