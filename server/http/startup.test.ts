import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { ToolInfo } from '../../shared.js'

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return address.port
}

async function directory(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), 'atoms-entry-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}

// Import the real entry point without inheriting the workspace .env, model
// credentials or proxy settings. Closing stdin also flushes exit hooks.
function launch(t: TestContext, cwd: string, port: number) {
  const entry = new URL('../index.ts', import.meta.url)
  const { NODE_OPTIONS, ATOMS_COVERAGE_DIR, NODE_V8_COVERAGE } = process.env
  const child = spawn(process.execPath, [
    '--import', import.meta.resolve('tsx'), '--input-type=module', '--eval',
    "process.stdin.resume().on('end', () => process.exit(0)); await import(" + JSON.stringify(entry) + ')',
  ], { cwd, timeout: 20_000, env: { PORT: String(port), NODE_OPTIONS, ATOMS_COVERAGE_DIR, NODE_V8_COVERAGE } })
  let errors = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk })
  const closed = once(child, 'close')
  t.after(async () => {
    if (child.exitCode === null) child.stdin.end()
    await closed
  })
  return { child, closed, errors: () => errors }
}

test('real entry point refuses invalid numeric settings before binding', async t => {
  const dir = await directory(t)
  const app = launch(t, dir, 0)
  const [code] = await app.closed
  assert.equal(code, 1)
  assert.match(app.errors(), /Invalid setting: PORT/)
})

test('default startup keeps the API available and logs only a generic warning if share cleanup fails', async t => {
  const dir=await directory(t)
  await mkdir(join(dir,'.local'))
  await writeFile(join(dir,'.local/shares'),'not a directory')
  const probe=createServer()
  const port=await listen(probe)
  await new Promise<void>(resolve=>probe.close(()=>resolve()))
  const app=launch(t,dir,port)
  const signal=AbortSignal.timeout(10000)
  await Promise.all([once(app.child.stdout,'data',{signal}),once(app.child.stderr,'data',{signal})])
  const result=await fetch('http://127.0.0.1:'+port+'/api/config')
  assert.equal(result.status,200)
  assert.deepEqual((await result.json()).providers,[])
  app.child.stdin.end()
  assert.deepEqual(await app.closed,[0,null])
  assert.match(app.errors(),/Share cleanup failed/)
  assert.ok(!app.errors().includes(dir))
})

test('production wiring serves the shell, applies plugin and quota config, and streams a loopback model', async t => {
  const dir = await directory(t)
  const calls: string[] = []
  const model = createServer(async (req, res) => {
    let payload = ''
    for await (const part of req) payload += part
    calls.push(payload)
    if (calls.length > 1) {
      res.writeHead(429)
      res.end('private-upstream-body')
      return
    }
    const args = { changes: [{ path: 'index.html', content: '<p>Ready</p>' }], reply: 'ready' }
    const call = { index: 0, id: 'tool', function: { name: 'save_project', arguments: JSON.stringify(args) } }
    const packet = { choices: [{ delta: { tool_calls: [call] }, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 123, completion_tokens: 56 } }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: ' + JSON.stringify(packet) + '\n\ndata: [DONE]\n\n')
  })
  const endpoint = 'http://127.0.0.1:' + await listen(model)
  t.after(() => { model.close() })
  await writeFile(join(dir, '.env'), [
    'DEEPSEEK_API_KEY=fixture-credential', 'MODEL=fixture-model', 'MODEL_BASE_URL=' + endpoint,
    'PUBLIC_ORIGIN=https://studio.example', 'ENABLED_PLUGINS=search_files',
    'TRUST_PROXY=1', 'MINUTE_RUNS_PER_IP=1', 'QUOTA_FILE=data/ledger.json',
  ].join('\n'))
  await mkdir(join(dir, 'dist/assets'), { recursive: true })
  await mkdir(join(dir, 'dist/plugins'))
  await writeFile(join(dir, 'dist/plugins/check-ui.json'), '{"schema":1}')
  for (const bad of ['A.json', 'x.json', 'private.file.json', 'long-' + 'a'.repeat(20) + '.json', 'tool.js']) {
    await writeFile(join(dir, 'dist/plugins', bad), 'private-data')
  }
  await writeFile(join(dir, 'dist/assets/other.json'), 'private-data')
  await writeFile(join(dir, 'dist/index.html'), '<main>App shell</main>')
  await writeFile(join(dir, 'dist/assets/main.js'), 'window.ready=true')
  const probe = createServer()
  const port = await listen(probe)
  await new Promise<void>(resolve => probe.close(() => resolve()))
  const base = 'http://127.0.0.1:' + port
  const app = launch(t, dir, port)
  const [banner] = await Promise.race([
    once(app.child.stdout, 'data', { signal: AbortSignal.timeout(10_000) }),
    app.closed.then(() => { throw Error('Startup failed: ' + app.errors()) }),
  ])
  assert.match(String(banner), /AtomsDev listening/)
  const config: {model: string; tools: ToolInfo[]} = await (await fetch(base + '/api/config')).json()
  assert.equal(config.model, 'fixture-model')
  assert.deepEqual(config.tools.filter(t => t.plugin).map(t => t.name), ['search_files'])
  assert.doesNotMatch(JSON.stringify(config), /fixture-credential|127\.0\.0\.1/)
  const shell = await fetch(base + '/s/' + 'a'.repeat(24))
  assert.equal(await shell.text(), '<main>App shell</main>')
  assert.match(shell.headers.get('x-robots-tag')!, /noindex/)
  assert.equal(shell.headers.get('cache-control'), 'no-cache')
  assert.equal(shell.headers.get('x-content-type-options'), 'nosniff')
  const csp = (response:Response)=>response.headers.get('content-security-policy')!.split(';').map(s=>s.trim())
  const workspace = await fetch(base + '/')
  assert.ok(csp(workspace).includes("connect-src 'self' https://raw.githubusercontent.com"))
  assert.ok(csp(shell).includes("connect-src 'self'"))
  for (const response of [workspace, shell]) {
    assert.ok(csp(response).includes("form-action 'none'"))
    assert.ok(csp(response).includes("worker-src 'self'"))
    assert.equal(response.headers.get('cross-origin-opener-policy'), 'same-origin')
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin')
    assert.match(response.headers.get('permissions-policy')!, /display-capture=\(\)/)
    assert.match(response.headers.get('permissions-policy')!, /clipboard-write=\(self\)/)
  }
  const preset = await fetch(base + '/plugins/check-ui.json?version=1')
  assert.equal(preset.headers.get('content-type'), 'application/json; charset=utf-8')
  assert.equal(preset.headers.get('cache-control'), 'no-cache')
  assert.deepEqual(await preset.json(), { schema: 1 })
  for (const path of ['plugins/A.json', 'plugins/x.json', 'plugins/private.file.json',
    'plugins/long-' + 'a'.repeat(20) + '.json', 'plugins/tool.js', 'assets/other.json', 'plugins/missing.json']) {
    assert.equal((await fetch(base + '/' + path)).status, 404, path)
  }
  const asset = await fetch(base + '/assets/main.js?v=2', { method: 'HEAD' })
  assert.match(asset.headers.get('cache-control')!, /immutable/)
  assert.match(asset.headers.get('content-type')!, /javascript/)
  assert.equal(await asset.text(), '')
  assert.equal((await fetch(base + '/assets/missing.js')).status, 404)

  const post = (ip: string) => fetch(base + '/api/generate', { method: 'POST',
    headers: { origin: 'https://studio.example', 'x-real-ip': ip, 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'private-test-request' }) })
  const packets = (await (await post('192.0.2.1')).text()).trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(packets.find(p => p.type === 'usage'), { type: 'usage', input: 123, output: 56 })
  assert.equal(packets.at(-1).result.files['index.html'], '<p>Ready</p>')
  assert.match(calls[0], /search_files/)
  assert.doesNotMatch(calls[0], /inspect_structure/)
  assert.equal((await post('192.0.2.1')).status, 429)
  const failed = await (await post('192.0.2.2')).text()
  assert.match(failed, /"type":"error","code":"provider"/)
  assert.equal(calls.length, 2)
  const ledger = await readFile(join(dir, 'data/ledger.json'), 'utf8')
  assert.equal(JSON.parse(ledger).length, 2)
  app.child.stdin.end()
  assert.deepEqual(await app.closed, [0, null])
  assert.match(app.errors(), /"status":429/)
  assert.doesNotMatch(ledger + failed + app.errors(), /192\.0\.2\.|private-|fixture-credential/)
})
