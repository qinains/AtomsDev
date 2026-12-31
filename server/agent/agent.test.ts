import assert from 'node:assert/strict'
import test from 'node:test'
import type { AgentEvent, AgentInput } from '../../shared.js'
import { WorkingHistory } from './history.js'
import { AgentError, generate } from './index.js'
import { BudgetPaused } from './checkpoint.js'
import { coreTools } from './tools.js'
import { HistoryRejected, type Completion, type Provider, type ToolCall } from './provider.js'
import { validate } from './validate.js'

const prompt = 'Build a green calendar'
const input: AgentInput = { prompt, files: {}, apiKey: '', baseURL: '', model: '', signal: new AbortController().signal }
const files = { 'index.html': '<h1>Calendar</h1>', 'styles.css': 'h1 {color:green}' }
const plan = ['Create calendar', 'Style header']
const save = {
  plan, note: 'Green calendar', keep: [], reply: 'Use the green calendar',
  changes: Object.entries(files).map(([path, content]) => ({ path, content })),
}
const call = (name: string, args: object, id = 'id'): ToolCall =>
  ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } })
const batch = (...calls: ToolCall[]): Completion => ({ text: '', tokens: 100, calls })
const complete = batch(call('save_project', save))

function script(...responses: (Completion | Error)[]) {
  const requests: Parameters<Provider['complete']>[0][] = []
  const events: AgentEvent[] = []
  const emit = (event: AgentEvent) => events.push(event)
  const provider: Provider = {
    async complete(request) {
      requests.push({ ...request, messages: structuredClone(request.messages) })
      const step = responses.shift()
      assert.ok(step, 'unexpected request')
      if (step instanceof Error) throw step
      return step
    },
  }
  return { requests, provider, emit, events }
}

test('real tool plan, versioned memory and atomic literal edits without changing old files', async () => {
  const initial = script(complete)
  const first = await generate(input, initial.emit, initial)
  assert.deepEqual(first.files, files)
  assert.deepEqual(initial.events.filter(e => e.type === 'plan'), [{ type: 'plan', tasks: plan }])
  const changes = [{ path: 'styles.css', find: 'green', content: 'red' }]
  const edits = script(
    batch(call('read_files', { paths: ['styles.css'] })),
    batch(call('save_project', { ...save, note: 'Red calendar', changes })),
  )
  const second = await generate({ ...input, ...first, prompt: 'Make it red' }, edits.emit, edits)
  assert.deepEqual(first.files, files)
  assert.deepEqual(second.files, { ...files, 'styles.css': 'h1 {color:red}' })
  assert.ok(edits.requests[0].messages.some(m => m.content === prompt))
  assert.match(edits.requests[1].messages.at(-1)!.content, /color:green/)
  const recall = script(
    batch(call('context_history', { action: 'search', query: 'green' })),
    batch(call('save_project', { ...save, keep: [1] })),
  )
  const third = await generate({ ...input, ...second, prompt: 'Bring back the first palette' }, recall.emit, recall)
  assert.ok(!recall.requests[0].messages.some(m => m.content === prompt))
  assert.match(recall.requests[1].messages.at(-1)!.content, /Build a green calendar/)
  assert.deepEqual((third.state as { keep: number[] }).keep, [1, 3])
  assert.deepEqual(third.files, first.files)
})

test('only explicit prompt references temporarily recall folded turns, not plans or attachments', async () => {
  const state = {
    turns: ['old palette', 'unrelated prices', 'other rules'].map((request, i) => ({ id: i + 1, request, reply: 'saved' })),
    keep: [], note: 'base',
  }
  const fixture = script(complete)
  const result = await generate({
    ...input, state, prompt: '恢复第一轮的配色', plan: '第2轮',
    attachments: [{ kind: 'text', name: 'brief.txt', text: 'turn 3' }],
  }, fixture.emit, fixture)
  const current = fixture.requests[0].messages.at(-1)!.content
  assert.match(current, /old palette/)
  assert.doesNotMatch(current, /unrelated prices|other rules/)
  assert.deepEqual((result.state as { keep: number[] }).keep, [4])
  assert.equal(fixture.events.filter(e => e.type === 'context' && e.action === 'recall').length, 1)
})

test('save selection schema exposes only archived IDs, never the temporary tool batch or the next ID', async () => {
  const fixture = script(batch(call('context_history', { action: 'list' })), complete)
  const state = {
    turns: [4, 7].map(id => ({ id, request: 'original ' + id, reply: 'saved' })),
    keep: [7], note: '',
  }
  await generate({ ...input, state }, fixture.emit, fixture)
  for (const { tools } of fixture.requests) {
    const schema = (name: string) => JSON.parse(JSON.stringify(tools.find(t => t.name === name)!.parameters))
    assert.deepEqual(schema('save_project').properties.keep.items.enum, [4, 7])
    assert.equal(schema('context_history').properties.keep.items.enum, undefined)
  }
})

test('browser edits preserve UI contracts and isolate script initialization', async () => {
  for (const target of ['web', 'app'] as const) {
    const fixture = script(complete)
    await generate({ ...input, target }, fixture.emit, fixture)
    const system = fixture.requests[0].messages[0].content
    assert.match(system, /accessible names/)
    assert.match(system, /deferred requirements/)
    assert.match(system, /implicit globals/)
    assert.match(system, /single source of truth/)
    assert.match(system, /shadow/)
  }
})

test('context edits are atomic, never restore untrusted roles, never split a batch', () => {
  const state = {
    turns: [{ id: 1, request: prompt, reply: 'Green', role: 'system', tool_calls: [{}] }],
    keep: [1], note: '', extra: 'ignored',
  }
  const history = new WorkingHistory(state, () => {})
  history.append('', [call('a', {}), call('b', {}, 'other')], ['a', 'b'])
  const render = () => history.messages('system', 'latest')
  const before = render()
  assert.deepEqual(before.map(r => r.role), ['system', 'user', 'assistant', 'user', 'assistant', 'tool', 'tool'])
  assert.deepEqual(before[2], { role: 'assistant', content: 'Green' })
  for (const invalid of [[2, 1], [1, 1], [3], [{ role: 'system' }], '1']) {
    assert.throws(() => history.select(invalid, 'fake'))
    assert.deepEqual(render(), before)
  }
  history.manage({ action: 'edit', keep: [], note: 'summary' })
  assert.deepEqual(render().map(m => m.role), ['system', 'user'])
  assert.match(render()[1].content, /latest/)
  assert.match(history.manage({ action: 'read', id: 2 }), /"other"/)
  history.manage({ action: 'reset_edit' })
  assert.deepEqual(render(), before)
  assert.throws(() => history.append('', [call('a', {})], []))
  assert.deepEqual(render(), before)
})

test('rejecting an unaccepted edit retains the new evidence without rerunning tools', async () => {
  const state = { turns: [{ id: 1, request: prompt, reply: 'Green' }], keep: [1], note: '' }
  const edit = batch(call('context_history', { action: 'edit', keep: [], note: 'trim' }))
  const fixture = script(edit, new HistoryRejected(), complete)
  await generate({ ...input, state }, fixture.emit, fixture)
  const [, rejected, restored] = fixture.requests
  assert.ok(!rejected.messages.some(m => m.content === prompt))
  assert.ok(restored.messages.some(m => m.content === prompt))
  assert.equal(restored.messages.filter(m => m.role === 'tool').length, 1)
  assert.equal(fixture.events.filter(e => e.type === 'context' && e.action === 'edit').length, 1)
  const fail = script(edit, new Error('transport'))
  await assert.rejects(generate({ ...input, state }, fail.emit, fail),
    e => e instanceof AgentError && e.code === 'stream' && !e.message.includes('transport'))
  assert.equal(fail.requests.length, 2)
})

test('compile errors stay in the draft, with a bounded automatic repair loop', async () => {
  const app = { path: 'app.js', content: 'let broken = ;' }
  const broken = batch(call('save_project', { ...save, changes: [...save.changes, app] }))
  const fixed = batch(call('save_project', { ...save, changes: [{ ...app, find: ' = ;', content: '= 1;' }] }))
  const retry = script(broken, fixed)
  const result = await generate(input, retry.emit, retry)
  assert.equal(result.files['app.js'], 'let broken= 1;')
  assert.match(retry.requests[1].messages.at(-1)!.content, /Draft updated but invalid/)
  const failure = script(broken, broken, broken)
  await assert.rejects(generate(input, failure.emit, failure), /未通过检查/)
  assert.deepEqual(input.files, {})
})

test('only whitelisted project paths; failed mixed edits are not partially applied', async () => {
  const bad = batch(call('save_project', { ...save, changes: [
    { path: 'index.html', content: '<p>invalid edit</p>' }, { path: '../bad', content: 'bad' },
  ] }))
  const fixture = script(bad, batch(call('read_files', { paths: ['index.html'] })), complete)
  await generate({ ...input, files }, fixture.emit, fixture)
  assert.match(fixture.requests[2].messages.at(-1)!.content, /Calendar/)
  assert.throws(() => validate({ ...files, 'index.html': '<script>foo(</script><div/>' }))
  assert.throws(() => validate({ ...files, 'index.html': '<img src="https://invalid.test/image">' }))
  assert.throws(() => validate({ ...files, 'app.js': 'a'.repeat(100001) }))
  validate({ ...files, 'app.js': 'throw new Error("never executed")' })
})

test('standalone save validates prior requirements even when no new prompt is supplied', () => {
  const history = new WorkingHistory({ turns: [{id:1,request:'Use a "Save" button',reply:'ok'}], keep:[1], note:'' }, () => {})
  const tool = coreTools.find(tool => tool.name === 'save_project')!
  const html = '<button type="reset"><span>Save</span> $9</button>'
  assert.throws(() => tool.run({ changes:[{path:'index.html',content:html}] },
    { history, files:{}, emit:() => {}, signal:input.signal }), /aria-label/)
  tool.run({ ...save, changes:[{path:'index.html',content:'<button type="reset">Save</button>'}],
    constraints:[{key:'action',value:'Save'}] }, { history, files:{}, emit:() => {}, signal:input.signal })
  assert.equal(history.checkpoint('no source prompt','ok').rules,undefined)
})

test('non-object tool arguments invalidate the entire batch, and non-Error plugin failures stay private', async () => {
  let runs=0
  const inspect=call('inspect',{})
  const fixture=script(batch(inspect,call('save_project',[],'bad')),batch(inspect),complete)
  await generate(input,fixture.emit,{ ...fixture, tools:[{
    name:'inspect',description:'inspect',parameters:{},run(){ runs++; throw { detail:'private fixture' } },
  }] })
  assert.equal(runs,1)
  assert.ok(!fixture.requests[1].messages.some(m=>m.role==='tool'))
  assert.equal(fixture.requests[2].messages.at(-1)?.content,'Tool error: Invalid operation')
  assert.doesNotMatch(JSON.stringify(fixture.events), /private fixture/)
})

test('plugins receive only workspace capabilities and cancellation stops generation', async () => {
  const fixture = script(batch(call('inspect', {})), complete)
  await generate(input, fixture.emit, { ...fixture, tools: [{
    name: 'inspect', description: 'Inspect draft', parameters: { type: 'object' },
    run(_, workspace) {
      assert.ok(!('apiKey' in workspace))
      return 'Custom result'
    },
  }] })
  assert.equal(fixture.requests[1].messages.at(-1)!.content, 'Custom result')
  await assert.rejects(generate({ ...input, signal: AbortSignal.abort() }, fixture.emit, fixture), /aborted/i)
  const over = script({ ...complete, truncated: true, tokens: 15000 }, { ...complete, truncated: true, tokens: 10000 })
  await assert.rejects(generate(input, over.emit, over), /上限/)
  assert.deepEqual(over.requests.map(r => r.maxTokens), [15000, 10000])
})

test('a long build can exceed the old per-request limit and still repair the draft', async () => {
  const html = '<button>Start</button><script type="application/json">{}</script>'
  const initial = batch(call('save_project', { ...save, changes: [{ path: 'index.html', content: html }] }))
  const js = 'document.querySelector("button").onclick = () => document.title = "Running"'
  const fixed = batch(call('save_project', { ...save, changes: [{ path: 'app.js', content: js }] }))
  const retry = script({ ...initial, tokens: 13000 }, fixed)
  const result = await generate(input, retry.emit, retry)
  assert.deepEqual(result.files, { 'index.html': html, 'app.js': js })
  assert.deepEqual(retry.requests.map(r => r.maxTokens), [15000, 12000])
  assert.match(retry.requests[1].messages.at(-1)!.content, /Buttons have no JS/)
})

test('truncated responses retry with a compact prompt; incomplete batches do not enter history', async () => {
  const broken = call('save_project', {})
  broken.function.arguments = '{"changes":"partial-body'
  const malformed = batch(call('read_files', { paths: ['app.js'] }, 'read'), broken)
  const fixture = script({ ...malformed, truncated: true, tokens: 15000 }, malformed, complete)
  const result = await generate(input, fixture.emit, fixture)
  assert.deepEqual(result.files, files)
  assert.deepEqual(fixture.requests.map(r => r.maxTokens), [15000, 10000, 9900])
  assert.match(fixture.requests[1].messages.at(-1)!.content, /compact/)
  assert.ok(!JSON.stringify(fixture.requests[2].messages).includes('partial-body'))
  assert.ok(!fixture.events.some(e => e.type === 'tool' && e.name === 'read_files'))
  const fail = script({ ...malformed, tokens: 15000 }, { ...malformed, tokens: 10000 })
  await assert.rejects(generate(input, fail.emit, fail),
    e => e instanceof AgentError && e.code === 'malformed' && !e.message.includes('partial-body'))
})

test('static sites and native controls work without JS; inline and delegated controls are accepted', () => {
  const check = (html: string) => validate({ 'index.html': html })
  check('<p>Profile</p>')
  check('<button popovertarget="info">Open</button><p popover id="info">Help</p>')
  check('<form><button type="reset">Reset</button></form>')
  check('<dialog open><form method="dialog"><button>Close</button></form></dialog>')
  check('<form onsubmit="return false"><button>Submit</button></form>')
  check('<button onclick="this.remove()">Remove</button>')
  check('<button>Start</button><script>document.onclick = () => {}</script>')
  assert.throws(() => check('<button>Start</button><script>  </script>'), /Buttons/)
  assert.throws(() => check('<input type="button" value="Pause">'), /Buttons/)
  assert.throws(() => validate({ 'index.html': '<button>Start</button>', 'app.js': '"use strict"; // TODO' }), /Buttons/)
})

test('small revisions receive source once, separately from instructions, and never persist the injected source', async () => {
  const project = { 'index.html': '<p data-name="initial-secret">old</p>' }
  const fixture = script(batch(call('context_history', {action:'list'})), complete)
  const result = await generate({...input,files:project},fixture.emit,fixture)
  const messages = fixture.requests[0].messages
  assert.match(messages.findLast(m=>m.role==='user')!.content,/initial-secret/)
  assert.doesNotMatch(messages[0].content,/initial-secret/)
  assert.doesNotMatch(JSON.stringify([fixture.requests[1].messages,result.state,fixture.events]),/initial-secret/)
  assert.equal(fixture.events.filter(e=>e.type==='context' && e.action==='prefill').length,1)
  const medium = script(complete)
  await generate({...input,files:{...project,'styles.css':'x'.repeat(12000)}},medium.emit,medium)
  assert.match(JSON.stringify(medium.requests[0].messages),/initial-secret/)
  const large = script(complete)
  await generate({...input,files:{'index.html':'initial-secret'+'x'.repeat(24000)}},large.emit,large)
  assert.doesNotMatch(JSON.stringify(large.requests[0].messages),/initial-secret/)
})

test('multi-turn edits repair ambiguous button names from active requirements without reviving folded requirements', async()=>{
  const prompt='给卡片加一行说明'
  const state={turns:[{id:1,request:'增加“预约”按钮',reply:'完成'}],keep:[1],note:''}
  const html='<button><span>预约</span><small>仅剩 2 位</small></button>'
  const js='document.querySelector("button").onclick=()=>{}'
  const ambiguous=batch(call('save_project',{...save,changes:[{path:'index.html',content:html}]}))
  const fix=batch(call('save_project',{...save,changes:[{path:'index.html',find:'<button>',content:'<button aria-label="预约">'}]}))
  const base={...input,files:{'app.js':js},prompt,state}
  const checked=script(ambiguous,fix)
  const result=await generate(base,checked.emit,checked)
  assert.equal(checked.requests.length,2)
  assert.match(checked.requests[1].messages.at(-1)!.content,/aria-label/)
  assert.match(result.files['index.html'],/aria-label="预约"/)
  const inactive=script(ambiguous)
  await generate({...base,state:{...state,keep:[]}},inactive.emit,inactive)
  assert.equal(inactive.requests.length,1)
  const direct=script(ambiguous,fix)
  await generate({...base,prompt:'新增「预约」按钮',state:null},direct.emit,direct)
  assert.equal(direct.requests.length,2)
})

test('request and cumulative character limits stop unproductive agents', async () => {
  const search = batch(call('context_history', { action: 'list' }))
  const loop = script(...Array(8).fill(search))
  const budget = (e: unknown) => e instanceof AgentError && e.code === 'budget'
  await assert.rejects(generate(input, loop.emit, loop), budget)
  assert.equal(loop.requests.length, 7)
  assert.deepEqual(loop.requests.at(-1)!.tools.map(t=>t.name),['save_project'])
  const read = batch(call('read_files', { paths: ['app.js'] }))
  const large = script(...Array(8).fill(read))
  await assert.rejects(generate({ ...input, files: { 'app.js': 'x'.repeat(80000) } }, large.emit, large), budget)
  assert.equal(large.requests.length, 3)
  assert.match(large.requests[2].messages.at(-1)!.content, /repeated unchanged read/)
  assert.equal(large.events.filter(e=>e.type==='tool' && e.name==='read_files').length,2)
  const cost = large.requests.reduce((sum, r) => sum + JSON.stringify(r.messages).length, 0)
  assert.ok(cost < 120000, 'bounded repeated reads must use less than half the cumulative budget')
  assert.ok(large.events.some(e => e.type === 'context' && e.action === 'compact'))
  assert.ok(large.requests.every(r => r.messages.filter(m => m.role === 'tool').length <= 1))
  // Distinct ranges must still reach the cumulative budget independently of the loop guard.
  const oversized = script(...Array.from({ length: 8 }, (_, offset) =>
    batch(call('read_files', { paths: ['app.js'], limit: 40000, offset }))))
  await assert.rejects(generate({ ...input, files: { 'app.js': 'x'.repeat(80000) } }, oversized.emit, oversized), budget)
  assert.ok(oversized.requests.length < 7)
  assert.ok(!oversized.events.some(e => e.type === 'status' && e.text.includes('重复读取')))
  assert.ok(oversized.requests.reduce((sum, r) => sum + JSON.stringify(r.messages).length, 0) <= 240000)
})

test('a different range, a failed read and an intervening operation reset the read guard', async () => {
  const read = (offset?:number) => batch(call('read_files', { paths: ['index.html'], offset }))
  const invalid = batch(call('read_files', { paths: ['bogus'] }))
  const f = script(read(), read(0), read(1), invalid, read(1), complete)
  await generate({ ...input, files }, f.emit, f)
  assert.equal(f.requests.length, 6)
  assert.match(f.requests[2].messages.at(-1)!.content, /repeated unchanged read/)
  assert.equal(f.events.filter(e => e.type === 'status' && e.text.includes('重复读取')).length, 1)
})

test('repeated history block reads stop before executing a third read and resume with the evidence', async () => {
  const read = batch(call('context_history', { action: 'read', id: 1 }))
  const f = script(read, read, read)
  const state = { turns: [{ id: 1, request: 'Green', reply: 'OK' }], keep: [], note: '' }
  const error = await generate({ ...input, state }, f.emit, f).catch(e => e)
  assert.ok(error instanceof BudgetPaused)
  assert.equal(error.point.steps, 3)
  const resumed = script(complete)
  await generate({ ...input, state, resumePoint: error.point }, resumed.emit, resumed)
  assert.equal(resumed.requests[0].messages.filter(m => m.role === 'tool' && m.content.includes('Green')).length, 2)
})

test('cumulative input pressure folds even a below-threshold batch and preserves the latest evidence and image', async () => {
  const reports = ['large','middle','latest'].map(id=>batch(call('report',{id},id)))
  const fixture = script(...reports,complete)
  const image = 'data:image/png;base64,QQ=='
  const result = await generate({...input,attachments:[{kind:'image',name:'layout.png',dataURL:image}]},fixture.emit,{
    ...fixture,tools:[{name:'report',description:'inspect',parameters:{},run({id}) {
      // Leave space for four base prompts, one 15k report and the final short result, not two copies of the report.
      if(id==='large') return 'x'.repeat(240000-4*JSON.stringify(fixture.requests[0].messages).length-25000)
      return id==='middle'?'m'.repeat(15000):'ready'
    }}],
  })
  assert.deepEqual(result.files,files)
  const last=fixture.requests[3].messages
  assert.deepEqual(last.filter(m=>m.role==='tool').map(m=>m.content),['ready'])
  assert.deepEqual(last.find(m=>m.role==='user')?.images,[image])
  assert.ok(fixture.requests.reduce((sum,r)=>sum+JSON.stringify(r.messages).length,0)<=240000)
  assert.equal(fixture.events.filter(e=>e.type==='context' && e.action==='compact').length,2)
})

test('a budget checkpoint keeps readable evidence but no callback to the prior stream', async () => {
  const fixture=script({...batch(call('read_files',{paths:['index.html']})),tokens:25000})
  await assert.rejects(generate({...input,files},fixture.emit,fixture), error=>{
    assert.ok(error instanceof BudgetPaused)
    const count=fixture.events.length
    assert.match(error.point.history.manage({action:'read',id:1}),/Calendar/)
    assert.equal(fixture.events.length,count)
    return true
  })
})

test('budget preflight rolls back an oversized reset without sending or replaying old tool output', async () => {
  let executions = 0
  const fixture = script(
    batch(call('report', {})),
    batch(call('context_history', { action: 'edit', keep: [], note: 'facts' })),
    batch(call('context_history', { action: 'reset_edit' })),
    complete,
  )
  await generate(input, fixture.emit, {
    ...fixture, tools: [{ name: 'report', description: 'Report', parameters: { type: 'object' },
      run() { executions++; return 'x'.repeat(115000) } }],
  })
  assert.equal(executions, 1)
  assert.equal(fixture.requests.length, 4)
  assert.ok(fixture.events.some(e => e.type === 'context' && e.action === 'reset_edit'))
  assert.ok(fixture.events.some(e => e.type === 'context' && e.action === 'rollback'))
  const sent = fixture.requests.map(req => JSON.stringify(req.messages))
  assert.ok(sent.reduce((n, row) => n + row.length, 0) <= 240000)
  assert.match(sent[3], /facts/)
  assert.match(sent[3], /restored/)
  assert.doesNotMatch(sent[3], /x{100}/)
})

test('no tools and omitted usage charge the reserved output budget and never persist partial replies', async () => {
  const empty = { calls: [], text: 'not a project' }
  const fixture = script(empty, empty)
  await assert.rejects(generate(input, fixture.emit, fixture), e => e instanceof AgentError && e.code === 'no_tool')
  assert.deepEqual(fixture.requests.map(r => r.maxTokens), [15000, 10000])
  assert.ok(!JSON.stringify(fixture.requests[1].messages).includes(empty.text))
})

test('abort during provider or plugin execution prevents subsequent tools and checkpoint', async () => {
  for (const phase of ['provider', 'tool']) {
    const controller = new AbortController()
    const cancelled = new Error('test cancellation')
    let runs = 0
    const provider: Provider = {
      async complete({ signal }) {
        assert.equal(signal, controller.signal)
        if (phase === 'provider') controller.abort(cancelled)
        return batch(call('pause', {}), call('save_project', save, 'save'))
      },
    }
    const events: AgentEvent[] = []
    await assert.rejects(generate({ ...input, signal: controller.signal }, e => events.push(e), {
      provider,
      tools: [{
        name: 'pause', description: 'pause', parameters: {},
        async run() { runs++; controller.abort(cancelled); return 'not committed' },
      }],
    }), e => e === cancelled)
    assert.equal(runs, phase === 'tool' ? 1 : 0)
    assert.ok(!events.some(e => e.type === 'tool' || e.type === 'context'))
  }
})

test('invalid saved memory preserves valid project and accepted prior selection', async () => {
  const initial = script(complete)
  const first = await generate(input, initial.emit, initial)
  const fixture = script(batch(call('save_project', { ...save, keep: [999], note: 'invalid' })))
  const result = await generate({ ...input, state: first.state }, fixture.emit, fixture)
  assert.deepEqual(result.files, files)
  assert.equal((result.state as { note: string }).note, save.note)
  assert.ok(fixture.events.some(e => e.type === 'context' && e.action === 'rejected'))
})

test('an accepted edit is never rolled back after a later independent rejection', async () => {
  const edit = batch(call('context_history', { action: 'edit', keep: [], note: 'settled' }))
  const fixture = script(edit, batch(call('context_history', { action: 'list' })), new HistoryRejected(422))
  await assert.rejects(generate(input, fixture.emit, fixture), e => e instanceof AgentError && e.code === 'history')
  assert.equal(fixture.requests.length, 3)
  assert.ok(!fixture.events.some(e => e.type === 'context' && e.action === 'rollback'))
})

test('duplicate plugin registration fails before contacting the provider', async () => {
  const fixture = script()
  await assert.rejects(generate(input, fixture.emit, { ...fixture,
    tools: [{ name: 'save_project', description: 'duplicate', parameters: {}, run: () => 'unused' }],
  }), /Duplicate tool/)
  assert.equal(fixture.requests.length, 0)
})

test('bounded multi-file reads expose continuation offsets, missing files and exact second pages', async () => {
  const source = 'x'.repeat(20000) + 'target'
  const fixture = script(
    batch(call('read_files', { paths: ['styles.css', 'app.js'], limit: 20000 })),
    batch(call('read_files', { paths: ['styles.css'], offset: 20000 })),
    complete,
  )
  await generate({ ...input, files: { 'styles.css': source } }, fixture.emit, fixture)
  const [page, missing] = JSON.parse(fixture.requests[1].messages.at(-1)!.content)
  assert.equal(page.source.length, 20000)
  assert.equal(page.nextOffset, 20000)
  assert.deepEqual(missing, { path: 'app.js', missing: true })
  assert.deepEqual(JSON.parse(fixture.requests[2].messages.at(-1)!.content),
    [{ path: 'styles.css', source: 'target' }])
})

test('bad tool arguments and edits to nonexistent files return repairable errors without modifying the workspace', async () => {
  const fixture = script(
    batch(call('read_files', { paths: ['other.txt'] })),
    batch(call('save_project', { ...save, changes: [] })),
    batch(call('save_project', { ...save, changes: [{ path: 'app.js', find: 'missing', content: 'new' }] })),
    complete,
  )
  const result = await generate(input, fixture.emit, fixture)
  assert.deepEqual(result.files, files)
  assert.match(fixture.requests[1].messages.at(-1)!.content, /known paths/)
  assert.match(fixture.requests[2].messages.at(-1)!.content, /1 to 32 changes/)
  assert.match(fixture.requests[3].messages.at(-1)!.content, /exactly one literal/)
})

test('ambiguous replacements reject all edits, and dollar patterns remain literal in unique replacements', async () => {
  const css = { path: 'styles.css', find: 'green', content: 'red' }
  const change = { path: 'index.html', find: 'Header', content: '$& $$ $1' }
  const fixture = script(
    batch(call('save_project', { ...save, changes: [css, change] })),
    batch(call('save_project', { ...save, changes: [{ ...change, find: 'Old Header' }] })),
  )
  const result = await generate({ ...input, files: { ...files, 'index.html': '<p>Old Header, New Header</p>' } }, fixture.emit, fixture)
  assert.match(fixture.requests[1].messages.at(-1)!.content, /exactly one literal/)
  assert.equal(result.files['index.html'], '<p>$& $$ $1, New Header</p>')
  assert.equal(result.files['styles.css'], files['styles.css'])
})
