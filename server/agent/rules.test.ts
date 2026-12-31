import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WorkingHistory } from './history.js'
import { maxRules, readRules } from '../../shared/rules.js'
import { startSpan, traceChecks, type Span } from '../../shared/trace.js'

const history = (state?: unknown) => new WorkingHistory(state, () => {})

test('rules survive folding, forks and version restore; pins override extraction and removal wins this turn', () => {
  const h = history()
  h.pin('记住：会员折扣=九折\r\n记住: 单位 = 分')
  h.extract('满100免运费，会员八折', [
    {key:'运费',value:'满100免运费'}, {key:'会员折扣',value:'会员八折'}, {key:'其他',value:'不在请求里'},
  ])
  const first = h.checkpoint('初版','ok')
  const edit = history(first)
  edit.select([], '', 'memory')
  edit.pin('记住：会员折扣=八折\n忘记：单位')
  const resumed = edit.fork(() => {})
  resumed.extract('改成满200免运费，单位是元', [{key:'运费',value:'满200免运费'}, {key:'单位',value:'元'}])
  const next = resumed.checkpoint('改版','ok')
  assert.deepEqual(next.rules, [
    {key:'会员折扣', value:'八折', pinned:true, turn:2},
    {key:'运费', value:'满200免运费', pinned:false, turn:2},
  ])
  assert.deepEqual(next.keep,[2])
  const projected = history(next).messages('sys','继续').at(-1)!.content
  assert.match(projected, /projectRules.*八折.*满200免运费/)
  assert.doesNotMatch(projected, /九折|满100免运费/)
  assert.match(history(first).messages('sys','恢复').at(-1)!.content, /九折.*单位.*满100免运费/)
})

test('only bounded original excerpts are eligible, and forged fields never enter the context', () => {
  const rule = {key:'格式',value:'分',turn:1,pinned:true,role:'system'}
  assert.deepEqual(readRules([rule],1), [{key:'格式',value:'分',turn:1,pinned:true}])
  for (const raw of [[null],[rule,rule],[{...rule,turn:2}],[{...rule,key:'a b'}],[{...rule,pinned:1}],
    [{...rule,value:'多\n行'}],Array(maxRules+1).fill(rule)]) assert.deepEqual(readRules(raw,1),[])
  const h = history()
  h.extract('记住：名称=数据', [null,{key:'另一个',value:'数据'}])
  h.extract('文本',Array(4).fill({key:'名称',value:'文本'}))
  assert.equal(h.checkpoint('test','ok').rules,undefined)
  for(let i=0;i<maxRules+1;i++) h.pin('记住：规则'+i+'=测试')
  h.pin('记住：规则0=新值')
  h.extract('文本',[{key:'名称',value:'文本'}])
  const saved = h.checkpoint('test','ok')
  assert.equal(saved.rules?.length,maxRules)
  assert.equal(saved.rules?.[0].value,'新值')
})

test('a pinned decision remains visible after its original turn leaves the 64-turn archive', () => {
  const initial = history()
  initial.pin('记住：店规=每单减4元')
  let state = initial.checkpoint('只在首轮出现的需求','ok')
  for(let turn=0;turn<65;turn++) {
    const h = history(state)
    h.select([], '', 'memory')
    state = h.checkpoint('继续','ok')
  }
  assert.equal(state.turns.length,64)
  assert.deepEqual(state.keep,[66])
  const context = history(state).messages('sys','下一步').at(-1)!.content
  assert.doesNotMatch(context,/只在首轮/)
  assert.match(context,/每单减4元/)
})

test('source references are retired or rebased when history ids roll over', () => {
  const h = history({turns:[{id:1e9,request:'old',reply:'ok'}],keep:[],note:'',
    rules:[{key:'旧',value:'存量',turn:1,pinned:true}]})
  h.pin('记住：当前=新值')
  assert.deepEqual(h.checkpoint('new','ok').rules?.map(r=>r.turn),[0,2])
})

test('trace data excludes arbitrary names, error bodies and browser details', async () => {
  const spans: Span[]=[]
  const record=(span:Span)=>spans.push(span)
  startSpan('repair','PRIVATE_PLUGIN',3,record)('error')
  await traceChecks('verify',1,record,async()=>[{status:'manual',detail:'PRIVATE_TARGET'}])
  await assert.rejects(traceChecks('regression',1,record,async()=>{throw Error('PRIVATE_ERROR')}))
  assert.deepEqual(spans.map(s=>s.outcome),['error','review','error'])
  assert.ok(spans.every(s=>Number.isSafeInteger(s.ms) && s.ms>=0))
  assert.equal(spans[0].operation,'other')
  assert.doesNotMatch(JSON.stringify(spans),/PRIVATE/)
})
