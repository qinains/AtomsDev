import assert from 'node:assert/strict'

// Opt-in integration test. Makes two paid requests to a running AtomsDev instance.
const origin = process.argv[2] || 'http://127.0.0.1:17843'
async function turn(prompt, previous) {
  const started = Date.now()
  const response = await fetch(origin+'/api/generate',{
    method:'POST', headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({prompt,files:previous?.files,state:previous?.state}),
    signal:AbortSignal.timeout(255000)
  })
  assert.equal(response.status,200)
  const rows = (await response.text()).split('\n').filter(Boolean).map(line=>JSON.parse(line))
  const last = rows.at(-1)
  console.log(Math.round((Date.now()-started)/1000)+'s',rows.filter(r=>['plan','tool','context','usage','error'].includes(r.type)))
  assert.equal(last.type,'done',last.message)
  assert.ok(last.result.state)
  assert.ok(last.result.files['index.html'])
  assert.ok(rows.some(r=>r.type==='usage'))
  return last.result
}
const first = await turn('设计简洁的中文饮水计数器，有一个「喝一杯」按钮，点击后杯数增加 1，刷新后保留。用白色与海蓝色。')
const second = await turn('保留之前功能，新增「清零」按钮。',first)
assert.notDeepEqual(first.files,second.files)
const code = Object.values(second.files).join('\n')
assert.match(code,/清零/)
assert.match(code,/喝一杯/)
console.log('Two-turn smoke passed.')
