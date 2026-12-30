import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import test from 'node:test'
import { generate } from '../agent/index.js'
import { providerRegistry } from '../providers.js'

const paths = { chat: '/v1/chat/completions', responses: '/v1/responses', anthropic: '/v1/messages' }
const ua = 'AtomsDev/1.0 (Coding Agent; claude-compatible)'
const name = 'save_project'
const content = '<button onclick="this.textContent=1">Start</button>'
const args = JSON.stringify({ plan: ['Build'], keep: [], note: 'button', changes: [{ path: 'index.html', content }], reply: 'ready' })

function packets(path: string) {
  const id = 'call_1'
  if (path === paths.chat) return [
    { choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: args } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ]
  if (path === paths.responses) {
    const item = { type: 'function_call', id: 'fc_1', call_id: id, name, arguments: '' }
    return [
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.function_call_arguments.delta', output_index: 0, delta: args },
      { type: 'response.completed', response: { output: [{ ...item, arguments: args }] } },
    ]
  }
  return [
    { type: 'message_start', message: { role: 'assistant' } },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name, input: {} } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: args } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
    { type: 'message_stop' },
  ]
}

test('registry to live loopback HTTP: three SSE protocols preserve custom headers, isolate auth and save a project', async t => {
  const requests: { method?: string; path: string; headers: IncomingHttpHeaders; body: string }[] = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const path = req.url!
    requests.push({ method: req.method, path, headers: req.headers, body })
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    for (const packet of packets(path)) res.write('data: ' + JSON.stringify(packet) + '\n\n')
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close() })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const baseURL = 'http://127.0.0.1:' + address.port + '/v1/'
  const registry = providerRegistry({
    CHAT_KEY: 'fixture-chat', RESPONSES_KEY: 'fixture-responses', ANTHROPIC_KEY: 'fixture-anthropic',
    ROUTE: 'fixture-route',
    AI_PROVIDERS: JSON.stringify(Object.keys(paths).map(id => ({
      id, protocol: id, model: id + '-model', baseURL, apiKeyEnv: id.toUpperCase() + '_KEY',
      headers: { 'User-Agent': ua, 'X-Route': { env: 'ROUTE' } },
    }))),
  })
  for (const [id, path] of Object.entries(paths)) {
    const profile = registry.resolve(id)!
    assert.equal(profile.baseURL, baseURL.slice(0, -1))
    const events: string[] = []
    const result = await generate({ ...profile, files: {}, prompt: 'button', signal: AbortSignal.timeout(5000) },
      event => events.push(event.type === 'tool' ? event.name : event.type))
    assert.deepEqual(result.files, { 'index.html': content })
    assert.equal(result.reply, 'ready')
    assert.ok(events.includes('plan') && events.includes(name))
    assert.equal(requests.length, 1)
    const req = requests.shift()!
    assert.equal(req.method, 'POST')
    assert.equal(req.path, path)
    assert.equal(req.headers['user-agent'], ua)
    assert.equal(req.headers['x-route'], 'fixture-route')
    assert.equal(req.headers.authorization, id === 'anthropic' ? undefined : 'Bearer fixture-' + id)
    assert.equal(req.headers['x-api-key'], id === 'anthropic' ? 'fixture-anthropic' : undefined)
    assert.equal(req.headers['anthropic-version'], id === 'anthropic' ? '2023-06-01' : undefined)
    const payload = JSON.parse(req.body)
    assert.equal(payload.model, profile.model)
    assert.equal(payload.stream, true)
    assert.match(JSON.stringify(payload.tools), /"name":"save_project"/)
    assert.ok(!JSON.stringify([req.body, result, registry.manifest]).includes('fixture-'))
  }
})
