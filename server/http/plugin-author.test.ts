import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { generate } from '../agent/index.js'
import { providerRegistry } from '../providers.js'
import { studioServer } from './app.js'
import { RunLimits } from './limits.js'

test('author-plugin validates before admission and streams a real loopback tool proposal under a replayable lease', async t => {
  const plugin = { schema: 1, command: 'brief', version: '1.0.0', mode: 'plan',
    name: '页面规划', description: '生成页面规划', template: '规划一张产品介绍页', fields: [] }
  const requests: string[] = []
  const upstream = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push(body)
    const fn = { name: 'propose_plugin', arguments: JSON.stringify(plugin) }
    const packet = { choices: [{ delta: { content: 'hidden-response', tool_calls: [
      { index: 0, id: 'tool', function: fn },
    ] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 401, completion_tokens: 99 } }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: ' + JSON.stringify(packet) + '\n\ndata: [DONE]\n\n')
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  t.after(() => { upstream.close() })
  const address = upstream.address()
  assert.ok(address && typeof address === 'object')
  const providers = providerRegistry({ DEEPSEEK_API_KEY: 'test-only', MODEL_BASE_URL: 'http://127.0.0.1:' + address.port })
  const origin = 'https://studio.example'
  const server = studioServer({ providers, origin, trustProxy: false, timeout: 5000,
    limits: new RunLimits({ concurrent: 1, daily: 1, hourly: 1 }),
  }, generate)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close() })
  const local = server.address()
  assert.ok(local && typeof local === 'object')
  const url = 'http://127.0.0.1:' + local.port + '/api/generate'
  const id = randomUUID()
  const post = (extra: object, key = id) => fetch(url, {
    method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-run-id': key },
    body: JSON.stringify({ intent: 'author-plugin', prompt: '页面规划插件', providerId: 'deepseek', ...extra }),
  })
  for (const bad of [
    { intent: null }, { intent: 'other' }, { intent: 1 }, { state: null }, { attachments: [] },
    { target: 'app' }, { mode: 'build' }, { plan: 'x' }, { goal: {} }, { plugin }, { files: [] },
    { files: { 'index.html': '<p>private</p>' } }, { prompt: ' ' }, { prompt: 'x'.repeat(4001) },
  ]) assert.equal((await post(bad)).status, 400, JSON.stringify(bad))
  assert.equal(requests.length, 0)
  const text = await (await post({ files: {} })).text()
  const rows = text.trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(rows.at(-1), { type: 'done', result: { plugin, files: {}, state: null, reply: '' } })
  assert.deepEqual(rows.find(r => r.type === 'usage'), { type: 'usage', input: 401, output: 99 })
  assert.doesNotMatch(text, /hidden-response|test-only/)
  assert.equal(await (await post({})).text(), text)
  const replay = await fetch(url, { headers: { 'x-run-id': id, 'x-run-cursor': String(rows.length - 1) } })
  assert.deepEqual(JSON.parse(await replay.text()), rows.at(-1))
  assert.equal((await post({}, randomUUID())).status, 429)
  assert.equal(requests.length, 1)
  assert.deepEqual(JSON.parse(requests[0]).tools.map((t: {function: {name: string}}) => t.function.name), ['propose_plugin'])
})
