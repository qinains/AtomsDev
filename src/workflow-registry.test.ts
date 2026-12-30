import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { fetchPlugin, listPlugins, removePlugin, savePlugin, setPluginEnabled } from './workflow-registry.js'

const sample = {
  schema: 1, command: 'my-form', version: '1.0.0', name: '统计', description: '生成应用',
  mode: 'build', template: '创建{{app}}', fields: [{ key: 'app', label: '应用', initial: '统计' }],
} as const
const plugin = (command: string = sample.command) => ({ ...sample, command, fields: [...sample.fields] })
const origin = 'https://studio.example'
const builtin = '/plugins/my-form.json'
const github = 'https://raw.githubusercontent.com/team-1/workflows/main/examples/my-form.json'
const payload = JSON.stringify(sample)
const utf8 = new TextEncoder()
const signal = new AbortController().signal

function install(t: TestContext, key: string, value: unknown) {
  const old = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  t.after(() => {
    if (old) Object.defineProperty(globalThis, key, old)
    else Reflect.deleteProperty(globalThis, key)
  })
}

function storage(t: TestContext) {
  const data = new Map<string, string>()
  install(t, 'localStorage', { getItem: data.get.bind(data), setItem: data.set.bind(data) })
  return data
}

test('commands are unique, upgrades keep the disabled state and reads return fresh validated copies', t => {
  const data = storage(t)
  assert.deepEqual(listPlugins(), [])
  savePlugin(plugin())
  savePlugin(plugin('another'))
  setPluginEnabled(sample.command, false)
  savePlugin({ ...plugin(), version: '2.0.0' })
  const installed = listPlugins()
  assert.equal(installed.length, 2)
  assert.deepEqual(installed.find(item => item.plugin.command === sample.command),
    { plugin: { ...sample, version: '2.0.0' }, enabled: false })
  installed.length = 0
  assert.equal(listPlugins().length, 2)
  setPluginEnabled(sample.command, true)
  removePlugin('another')
  assert.equal(listPlugins()[0].enabled, true)
  removePlugin(sample.command)
  assert.deepEqual(listPlugins(), [])
  assert.throws(() => setPluginEnabled(sample.command, true), /找不到/)
  assert.equal(data.size, 1)
})

test('the 24-command limit still permits upgrades and validates writes before changing storage', t => {
  storage(t)
  for (let i = 0; i < 24; i++) savePlugin(plugin('demo-' + i))
  assert.throws(() => savePlugin(plugin()), /24/)
  savePlugin({ ...plugin('demo-5'), version: '1.0.1' })
  assert.equal(listPlugins().find(item => item.plugin.command === 'demo-5')?.plugin.version, '1.0.1')
  assert.throws(() => savePlugin(plugin('../invalid')))
  assert.equal(listPlugins().length, 24)
})

test('corrupt local entries cannot enable disabled commands, inject extra fields or bypass the limit', t => {
  const data = storage(t)
  savePlugin(plugin())
  const key = [...data.keys()][0]
  for (const raw of ['{', 'null', '{}', '[]', ' '.repeat(512 * 1024) + '[]']) {
    data.set(key, raw)
    assert.deepEqual(listPlugins(), [])
  }
  data.set(key, JSON.stringify([
    null, { enabled: 'yes', plugin: plugin('invalid') }, { enabled: true, plugin: { ...sample, script: 'bad' } },
    { enabled: false, plugin: sample }, { enabled: true, plugin: sample },
    ...Array.from({ length: 25 }, (_, i) => ({ enabled: true, plugin: plugin('demo-' + i) })),
  ]))
  assert.equal(listPlugins().length, 24)
  assert.deepEqual(listPlugins()[0], { enabled: false, plugin: sample })
})

test('private mode and quota errors never imply a successful change', t => {
  storage(t)
  savePlugin(plugin())
  const denied = () => { throw Error('private storage') }
  localStorage.setItem = denied
  for (const change of [() => removePlugin(sample.command), () => setPluginEnabled(sample.command, false), () => savePlugin(plugin())]) {
    assert.throws(change, /存储|保存/)
    assert.deepEqual(listPlugins(), [{ enabled: true, plugin: sample }])
  }
  localStorage.getItem = denied
  assert.deepEqual(listPlugins(), [])
  assert.throws(() => savePlugin(plugin()), /存储|读取/)
})

function network(t: TestContext, handler: typeof fetch) {
  install(t, 'location', { origin })
  install(t, 'fetch', handler)
}

test('only explicit catalog URLs or public raw JSON files are read, without cookies, redirects or referrer', async t => {
  const requests: string[] = []
  network(t, async (url, opts) => {
    requests.push(String(url))
    assert.equal(opts?.credentials, 'omit')
    assert.equal(opts?.redirect, 'error')
    assert.equal(opts?.referrerPolicy, 'no-referrer')
    assert.equal(opts?.cache, 'no-store')
    assert.ok(opts?.signal)
    assert.equal(opts.body, undefined)
    return new Response(payload, { headers: { 'content-type': url === github ? 'text/plain; charset=utf-8' : 'application/json' } })
  })
  for (const url of [builtin, origin + builtin, github]) assert.deepEqual(await fetchPlugin(url, signal), sample)
  for (const url of [
    'file:///plugins/demo.json', 'http://raw.githubusercontent.com/a/b/main/demo.json', 'https://example.com/a.json',
    '/api/config', '/plugins/a.json', '/plugins/sub/name.json', '/plugins/name.js', '/plugins/../plugins/name.json',
    builtin + '?v=1', builtin + '#part', '//studio.example' + builtin, github + '?token=private', github + '#',
    github.replace('https://', 'https://user:pw@'), github.replace('com/', 'com.evil/'),
    github.replace('/examples/', '/../'), github.replace('/examples/', '/%2e%2e/'), github.replace('.json', '.js'),
    'https://raw.githubusercontent.com/user/repo/file.json',
  ]) await assert.rejects(fetchPlugin(url, signal), /链接|地址/)
  assert.deepEqual(requests, [origin + builtin, origin + builtin, github])
})

test('non-JSON, bad responses, invalid UTF-8 and untrusted plugin shapes fail without reflecting server text', async t => {
  const replies = [
    new Response('private', { status: 404 }), new Response(null, { status: 204 }),
    new Response(payload, { headers: { 'content-type': 'text/html' } }),
    Object.defineProperty(new Response(payload), 'redirected', { value: true }),
    new Response('private'), new Response(Uint8Array.of(255)), new Response(JSON.stringify({ ...sample, script: 'private' })),
  ]
  network(t, async () => replies.shift()!)
  for (let n = replies.length; n > 0; n--) await assert.rejects(fetchPlugin(builtin, signal), (error: Error) => {
    assert.doesNotMatch(error.message, /private/)
    return true
  })
})

test('32 KiB is measured in bytes across chunks and oversized downloads stop at the first excess byte', async t => {
  const limit = 32 * 1024
  const full = utf8.encode(payload + ' '.repeat(limit - utf8.encode(payload).length))
  const split = utf8.encode(payload.slice(0, payload.indexOf('统计'))).length + 1
  let cancelled = 0
  function chunks(extra: boolean) {
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(full.slice(0, split))
        controller.enqueue(full.slice(split))
        if (extra) controller.enqueue(Uint8Array.of(32))
        else controller.close()
      },
      cancel() { cancelled++ },
    })
  }
  const headers = { 'content-type': 'application/json' }
  const replies = [new Response(chunks(false), { headers }), new Response(chunks(true), { headers }),
    new Response(chunks(true), { headers: { ...headers, 'content-length': String(limit + 1) } })]
  network(t, async () => replies.shift()!)
  assert.deepEqual(await fetchPlugin(builtin, signal), sample)
  for (let i = 0; i < 2; i++) await assert.rejects(fetchPlugin(builtin, signal), /32/)
  assert.equal(cancelled, 2)
})

test('network failure, timeout and user cancellation are separate; an aborted stream releases its reader', async t => {
  let calls = 0, cancelled = false
  network(t, async () => {
    if (++calls === 1) throw Error('private')
    return new Response(new ReadableStream({
      cancel() { cancelled = true; throw Error('transport already closed') },
    }), { headers: { 'content-type': 'application/json' } })
  })
  await assert.rejects(fetchPlugin(builtin, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(calls, 0)
  await assert.rejects(fetchPlugin(builtin, signal), /网络|下载|读取/)
  const controller = new AbortController()
  const pending = fetchPlugin(builtin, controller.signal)
  await new Promise<void>(resolve => setImmediate(resolve))
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.ok(cancelled)
  t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort(new DOMException('timeout', 'TimeoutError')))
  await assert.rejects(fetchPlugin(builtin, signal), /超时/)
})
