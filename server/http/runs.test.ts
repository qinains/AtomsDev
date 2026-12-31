import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import type { ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import { studioServer } from './app.js'
import { providerRegistry } from '../providers.js'
import { RunLimits } from './limits.js'
import { RunStream } from './runs.js'

const origin = 'https://studio.example'
const result = { reply: 'ready', files: { 'index.html': '<p>Hi</p>' }, state: {} }
const lines = async (res: Response) => (await res.text()).split('\n').filter(Boolean).map(s => JSON.parse(s))

test('only a pending probe accepts bounded feedback and reconnect skips answered draft code', async t => {
  const stream = new RunStream(3000, true, {}, () => {})
  t.after(() => stream.stop('aborted'))
  const replay = () => {
    const packets: { type: string; nonce: string; files: typeof result.files }[] = []
    const res = Object.assign(new EventEmitter(), {
      writeHead() {}, write(data: Buffer) { packets.push(JSON.parse(data.toString())) }, end() {},
    })
    stream.attach(res as unknown as ServerResponse, 0)
    res.emit('close')
    return packets
  }
  const pending = stream.preview(result.files, 0, 2)
  const [{ nonce, files }] = replay()
  assert.deepEqual(files, result.files)
  const ok = { outcome: 'pass', completed: 2 }
  assert.equal(stream.observe(randomUUID(), ok), false)
  for (const invalid of [null, { ...ok, text: 'private' }, { ...ok, completed: 1 },
    { ...ok, outcome: 'runtime' }, { outcome: 'compile', completed: 1 },
    { outcome: 'missing', completed: -1 }, { outcome: 'other', completed: 0 }]) {
    assert.equal(stream.observe(nonce, invalid), false)
  }
  assert.equal(stream.observe(nonce, ok), true)
  assert.equal(stream.observe(nonce, ok), false)
  assert.deepEqual(await pending, ok)
  stream.send({ type: 'done' }, true)
  const packets = replay()
  assert.deepEqual(packets.map(p => p.type), ['status', 'done'])
  assert.doesNotMatch(JSON.stringify(packets), /index.html/)
})

test('a draft exceeding the remaining replay capacity releases the pending probe', async () => {
  const stream = new RunStream(3000, true, {}, () => {})
  stream.send({ type: 'delta', text: 'a'.repeat(2 * 1024 * 1024 - 1024) })
  const result = await stream.preview({ 'index.html': 'x'.repeat(1024) }, 0, 1)
  assert.equal(result.outcome, 'unavailable')
  assert.equal(stream.stoppedBy, 'overflow')
})

test('probe timeout and cancellation unblock the runner without reporting a failed app', async () => {
  const stream = new RunStream(3000, true, {}, () => {})
  assert.equal((await stream.preview(result.files, 0, 1, 5)).outcome, 'unavailable')
  const pending = stream.preview(result.files, 0, 1)
  assert.equal((await stream.preview(result.files, 0, 1)).outcome, 'unavailable')
  stream.stop('aborted')
  assert.equal((await pending).outcome, 'unavailable')
  assert.equal(stream.signal.aborted, true)
})

async function fixture(t: TestContext, options: { timeout?: number; ttl?: number; grace?: number; pulse?: number; quota?: number } = {}) {
  const id = randomUUID()
  let calls = 0
  let finish!: () => void
  let onAbort!: () => void
  const stopped = new Promise<void>(resolve => { onAbort = resolve })
  const wait = new Promise<void>(resolve => { finish = resolve })
  const server = studioServer({
    providers: providerRegistry({DEEPSEEK_API_KEY:'fixture-only',MODEL:'test'}), trustProxy: false, origin,
    timeout: options.timeout ?? 3000, replay: options,
    limits: new RunLimits({ concurrent: 1, hourly: options.quota ?? 1, daily: options.quota ?? 1 }),
  }, async (input, emit) => {
    calls++
    emit({ type: 'plan', tasks: ['step'] })
    if (input.prompt === 'fail') throw new Error('do not leak: ' + input.apiKey)
    if (input.prompt === 'large') emit({ type: 'delta', text: 'x'.repeat(2 * 1024 * 1024) })
    if (input.prompt === 'many') for (let i = 0; i < 8300; i++) emit({ type: 'delta', text: 'x' })
    if (input.prompt === 'wait') {
      input.signal.addEventListener('abort', () => { onAbort(); finish() }, { once: true })
      await wait
      input.signal.throwIfAborted()
    }
    emit({ type: 'delta', text: 'ready' })
    return result
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { finish(); server.close() })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const url = 'http://127.0.0.1:' + address.port + '/api/generate'
  function request(method: string, extra: Record<string, string> = {}, prompt = 'ok', signal = AbortSignal.timeout(5000)) {
    return fetch(url, {
      method, signal,
      headers: { 'x-run-id': id, ...(method === 'GET' ? {} : { origin }), 'content-type': 'application/json', ...extra },
      body: method === 'POST' ? JSON.stringify({ prompt }) : undefined,
    })
  }
  return { request, finish, stopped, calls: () => calls }
}

test('disconnect and resume from a packet cursor; duplicate POST shares work and quota', async t => {
  const f = await fixture(t)
  const original = await f.request('POST', {}, 'wait')
  assert.equal(original.status, 200)
  await original.body!.cancel()
  const active = await f.request('GET', { 'x-run-cursor': '1' })
  assert.equal(active.status, 200)
  const duplicate = await f.request('POST')
  assert.equal(duplicate.status, 200)
  f.finish()
  const packets = await lines(duplicate)
  assert.deepEqual(packets.map(p => p.type), ['status', 'plan', 'delta', 'done'])
  assert.deepEqual(packets.at(-1).result, result)
  assert.deepEqual(await lines(active), packets.slice(1))
  assert.deepEqual(await lines(await f.request('GET', { 'x-run-cursor': '2' })), packets.slice(2))
  assert.deepEqual(await lines(await f.request('GET', { 'x-run-cursor': '4' })), [])
  assert.deepEqual(await lines(await f.request('POST')), packets)
  for (let i = 0; i < 6; i++) assert.deepEqual(await lines(await f.request('GET')), packets)
  assert.equal((await f.request('POST', { 'x-run-id': randomUUID() })).status, 429)
  assert.equal(f.calls(), 1)
})

test('origin, capability and cursor checks reject before starting or replaying generation', async t => {
  const f = await fixture(t)
  assert.equal((await f.request('PUT')).status,405)
  assert.equal((await f.request('POST',{'content-type':'text/plain'})).status,415)
  assert.equal((await f.request('DELETE',{'x-checkpoint-id':randomUUID()})).status,400)
  assert.equal((await f.request('POST',{'x-checkpoint-id':randomUUID()})).status,400)
  for (const method of ['GET', 'POST', 'DELETE']) {
    assert.equal((await f.request(method, { origin: 'https://another.example' })).status, 403)
    assert.equal((await f.request(method, { 'sec-fetch-site': 'cross-site' })).status, 403)
    assert.equal((await f.request(method, { 'x-run-id': 'not-valid' })).status, 400)
    assert.equal((await f.request(method, { 'x-run-id': '00000000-0000-0000-0000-000000000000' })).status, 400)
  }
  assert.equal((await f.request('DELETE')).status, 404)
  assert.equal((await f.request('GET')).status, 404)
  const ok = await f.request('POST')
  await ok.text()
  assert.equal(f.calls(), 1)
  for (const bad of ['-1', '1.2', 'NaN', '1e2', 'abc']) {
    assert.equal((await f.request('GET', { 'x-run-cursor': bad })).status, 400)
  }
  assert.equal((await f.request('GET', { 'x-run-cursor': '5' })).status, 416)
  assert.equal((await f.request('GET', { 'x-run-id': randomUUID() })).status, 404)
})

test('terminal failure is redacted, replayable without retry and expires', async t => {
  const f = await fixture(t, { ttl: 100 })
  const failure = await lines(await f.request('POST', {}, 'fail'))
  assert.equal(failure.at(-1).type, 'error')
  assert.doesNotMatch(JSON.stringify(failure), /fixture-only|do not leak/)
  assert.deepEqual(await lines(await f.request('GET')), failure)
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal((await f.request('GET')).status, 404)
  assert.equal(f.calls(), 1)
})

test('DELETE aborts active generation immediately and replays one terminal event', async t => {
  const f = await fixture(t)
  const active = await f.request('POST', {}, 'wait')
  const deletion = await f.request('DELETE')
  assert.equal(deletion.status, 200)
  assert.deepEqual(await deletion.json(), { ok: true })
  await f.stopped
  const packets = await lines(active)
  assert.equal(packets.at(-1).code, 'aborted')
  assert.equal(packets.filter(p => p.type === 'error').length, 1)
  assert.equal((await f.request('DELETE')).status, 200)
  assert.deepEqual(await lines(await f.request('GET')), packets)
})

test('deadline is independent of subscribers; blank heartbeats do not consume cursor values', async t => {
  const f = await fixture(t, { timeout: 100, pulse: 10 })
  const response = await f.request('POST', {}, 'wait')
  const data = await response.text()
  assert.match(data, /\n\n/)
  await f.stopped
  const tail = await lines(await f.request('GET', { 'x-run-cursor': '2' }))
  assert.equal(tail.length, 1)
  assert.equal(tail[0].code, 'timeout')
})

test('last disconnected reader starts a grace period then cancels upstream', async t => {
  const f = await fixture(t, { grace: 40, pulse: 10, timeout: 1000 })
  const controller = new AbortController()
  await f.request('POST', {}, 'wait', controller.signal)
  controller.abort()
  await f.stopped
  const packets = await lines(await f.request('GET'))
  assert.equal(packets.at(-1).code, 'aborted')
  assert.equal(f.calls(), 1)
})

test('a destroyed or throwing reader cannot interrupt siblings; pulse failures release the last lease',async()=>{
  let releases=0
  const stream=new RunStream(2000,false,{pulse:5},()=>{releases++})
  const writes:string[]=[]
  const fail=()=>{throw Error('closed socket')}
  const attach=(write:(chunk:Buffer|string,callback?:(e:Error)=>void)=>void,destroyed=false)=>{
    const reader=Object.assign(new EventEmitter(),{destroyed,write,writeHead(){},end(){}})
    assert.equal(stream.attach(reader as unknown as ServerResponse,0),200)
  }
  try {
    attach(fail,true)
    attach(fail)
    attach(chunk=>{if(chunk==='\n') fail()})
    attach((chunk,callback)=>{
      if(callback) callback(Error('write failed'))
      else writes.push(String(chunk))
    })
    stream.send({type:'status'})
    assert.deepEqual(writes,['{"type":"status"}\n'])
    assert.equal(stream.signal.aborted,false)
    await once(stream.signal,'abort')
    assert.equal(stream.stoppedBy,'aborted')
    assert.equal(releases,1)
  } finally {stream.stop('aborted')}
})

test('a stalled legacy socket with no close event is detached on the next heartbeat, releasing its lease once', async () => {
  let releases = 0
  let writes = 0
  const stream = new RunStream(2000, false, { pulse: 5 }, () => { releases++ })
  const reader = Object.assign(new EventEmitter(), {
    writeHead() {},
    // Some runtimes omit response.close and never acknowledge the final write.
    write() { writes++; return false },
    end() {},
  })
  try {
    assert.equal(stream.attach(reader as unknown as ServerResponse, 0), 200)
    await once(stream.signal, 'abort')
    assert.equal(stream.stoppedBy, 'aborted')
    assert.equal(writes, 1)
    reader.emit('error', Error('late socket error'))
    reader.emit('close')
    stream.send({ type: 'done' }, true)
    assert.equal(releases, 1)
    assert.equal(writes, 1)
  } finally { stream.stop('aborted') }
})

test('racing POSTs share one generation; reconnect during grace keeps the generation alive', async t => {
  const f = await fixture(t, { grace: 100, pulse: 10 })
  const first = new AbortController()
  const second = new AbortController()
  const pending = await Promise.all([first, second].map(c => f.request('POST', {}, 'wait', c.signal)))
  assert.deepEqual(pending.map(r => r.status), [200, 200])
  first.abort()
  second.abort()
  await new Promise(resolve => setTimeout(resolve, 35))
  const resumed = await f.request('GET', { 'x-run-cursor': '2' })
  assert.equal(resumed.status, 200)
  await new Promise(resolve => setTimeout(resolve, 150))
  f.finish()
  assert.deepEqual((await lines(resumed)).map(p => p.type), ['delta', 'done'])
  assert.equal(f.calls(), 1)
})

test('four simultaneous readers are admitted, excess readers cannot cancel the job', async t => {
  const f = await fixture(t)
  const readers = [await f.request('POST', {}, 'wait')]
  for (let i = 1; i < 4; i++) readers.push(await f.request('GET'))
  assert.equal((await f.request('GET')).status, 429)
  f.finish()
  for (const reader of readers) assert.deepEqual((await lines(reader)).at(-1).result, result)
  assert.equal(f.calls(), 1)
})

test('bounded run count retains older results and does not start untracked paid work', async t => {
  const f = await fixture(t, { quota: 40 })
  await lines(await f.request('POST'))
  for (let i = 1; i < 32; i++) {
    const response = await f.request('POST', { 'x-run-id': randomUUID() })
    assert.equal(response.status, 200)
    await response.text()
  }
  assert.equal((await f.request('POST', { 'x-run-id': randomUUID() })).status, 429)
  assert.deepEqual((await lines(await f.request('GET'))).at(-1).result, result)
  assert.equal(f.calls(), 32)
})

for (const prompt of ['many', 'large']) {
  test('bounded replay rejects ' + prompt + ' events without emitting a false done', async t => {
    const f = await fixture(t)
    const data = await (await f.request('POST', {}, prompt)).text()
    assert.ok(data.length <= 2 * 1024 * 1024)
    const packets = data.split('\n').filter(Boolean).map(s => JSON.parse(s))
    assert.ok(packets.length <= 8192)
    assert.equal(packets.at(-1).type, 'error')
    assert.equal(packets.at(-1).code, 'overflow')
    assert.deepEqual(await lines(await f.request('GET', { 'x-run-cursor': String(packets.length - 1) })), packets.slice(-1))
  })
}
