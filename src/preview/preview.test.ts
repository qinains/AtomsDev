import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import JSZip from 'jszip'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { bootstrap, readSnapshot, receiveFrame, storageKey, storageLimit } from './bridge.js'
import { Preview, projectArchive, removeProjectStorage } from './index.js'
import { renderDocument } from './render.js'
import { projectSources } from './sources.js'

const files = {
  'index.html': '<head><link rel="stylesheet" href="./styles.css?v=1"></head><h1>Hi</h1><script src="/app.js"></script>',
  'app.js': 'document.querySelector("h1").textContent = "OK";',
  'styles.css': 'body { color: coral; }',
}

test('both implicit and explicit files are bundled once and standalone', () => {
  for (const html of [files['index.html'], '<h1>Hi</h1>', '<script defer src="./app.js"></script><h1>Hi</h1>']) {
    const output = renderDocument({ ...files, 'index.html': html })
    assert.equal(output.split(files['app.js']).length, 2)
    assert.equal(output.split(files['styles.css']).length, 2)
    assert.ok(output.indexOf('<h1>Hi') < output.indexOf(files['app.js']))
    assert.doesNotMatch(output, /src=|href=|postMessage/)
  }
})

test('isolated preview injects the bridge before app code and neutralizes linked dependencies', () => {
  const output = renderDocument({
    'index.html': '<base href="/"><meta http-equiv=refresh content="1"><iframe></iframe>' +
      '<script src="remote.js"></script><script>window.ready=true</script>',
    'app.js': 'const sample = "</script>";',
  }, { bridge: 'const shim=1;' })
  assert.match(output, /default-src 'none'/)
  assert.ok(output.indexOf("default-src 'none'") < output.indexOf('const shim=1'))
  assert.ok(output.indexOf('const shim=1') < output.indexOf('window.ready=true'))
  assert.doesNotMatch(output, /<base|refresh|<iframe|remote\.js/)
  assert.ok(output.includes('const sample = "<\\/script>";'))
})

test('a link without an href and SVG script links do not consume implicit styles or scripts', () => {
  const output = renderDocument({ ...files, 'index.html':
    '<link rel="stylesheet"><svg><script href="discard.js"></script></svg><p>Ready</p>' })
  assert.doesNotMatch(output, /discard\.js|<link/)
  assert.ok(output.includes('<style>' + files['styles.css'] + '</style></head>'))
  assert.ok(output.includes('<p>Ready</p><script>' + files['app.js'] + '</script>'))
})

test('active preview is opaque; thumbnail sandbox has no script capability or storage bridge', () => {
  const render = (thumbnail: boolean) => renderToStaticMarkup(createElement(Preview, {
    files, projectId: 'preview', thumbnail,
  }))
  const preview = render(false)
  assert.match(preview, /sandbox="allow-scripts allow-forms"/)
  assert.match(renderDocument(files), /form-action 'none'/)
  assert.doesNotMatch(preview, /allow-same-origin/)
  assert.match(preview, /postMessage/)
  const thumbnail = render(true)
  assert.match(thumbnail, /sandbox=""/)
  assert.doesNotMatch(thumbnail, /postMessage/)
})

test('thumbnail mode does not execute app scripts, including plugin-generated code', () => {
  const result = renderDocument({}, 'thumbnail', [{
    id: 'alternate', supports: () => true,
    render: () => ({ html: '<b>ok</b><script>alert()</script>', js: 'alert()' }),
  }])
  assert.match(result, /script-src 'none'/)
  assert.match(result, /<b>ok<\/b>/)
  assert.doesNotMatch(result, /<script>|alert\(/)
  assert.throws(() => renderDocument({}), /index\.html/)
})

for (const [file, name] of [['app/index.tsx', '手机应用'], ['src/App.tsx', '网页应用']]) {
  test(name + ' thumbnails are static without loading the TSX compiler or exposing screen text', () => {
    const project = { [file]: 'privateText' }
    const output = renderDocument(project, 'thumbnail')
    assert.ok(output.includes(name))
    assert.doesNotMatch(output, /<script|privateText|Expo|React|AtomsWeb/)
    assert.throws(() => renderDocument(project), /加载/)
    assert.throws(() => renderDocument({ ...project, 'other.tsx': '' }, 'thumbnail'), /项目格式/)
  })
}

test('export contains standalone app and original files, never caller-controlled paths', async () => {
  const project = { ...files, '../outside.txt': 'bad', '.env': 'private', '.editorconfig': 'bad' }
  const sources = projectSources(project)
  assert.equal(sources.entry, 'source/index.html')
  assert.deepEqual(Object.keys(sources.files).sort(), ['.editorconfig', 'source/app.js', 'source/index.html', 'source/styles.css'])
  assert.match(sources.files['.editorconfig'], /indent_size = 2/)
  const blob = await projectArchive(project)
  const zip = await JSZip.loadAsync(await blob.arrayBuffer())
  for (const [path, content] of Object.entries(sources.files)) {
    assert.equal(await zip.file(path)?.async('string'), content)
  }
  assert.equal(zip.file('.env'), null)
  assert.equal(await zip.file('index.html')?.async('string'), renderDocument(files))
  assert.equal(await zip.file('source/index.html')?.async('string'), files['index.html'])
  assert.equal(await zip.file('source/app.js')?.async('string'), files['app.js'])
  assert.ok(!Object.keys(zip.files).some(key => key.includes('outside.txt')))
})

test('the source browser can read the generated screen without loading a scaffold or mutating the version', () => {
  for (const entry of ['src/App.tsx', 'app/index.tsx']) {
    const project = Object.freeze({ [entry]: 'screen' })
    const sources = projectSources(project)
    assert.equal(sources.entry, entry)
    assert.equal(sources.files[entry], 'screen')
    assert.equal(sources.template?.entry, entry)
    assert.deepEqual(Object.keys(project), [entry])
  }
})

test('unsupported projects and legacy framesets cannot become blank previews or partial archives', async () => {
  for (const [invalid, reason] of [
    [{ 'src/ignored.tsx': 'missing entry' }, /不支持此项目格式/],
    [{ 'index.html': '<frameset></frameset>' }, /需要标准 HTML 文档/],
  ] as const) {
    const markup = renderToStaticMarkup(createElement(Preview, { files: invalid, projectId: 'invalid' }))
    assert.match(markup, /role="alert"/)
    assert.match(markup, reason)
    assert.doesNotMatch(markup, /<iframe/)
    await assert.rejects(projectArchive(invalid), reason)
  }
})

test('single-file export needs no optional sources and strips inert external dependencies', async () => {
  const html = '<head><link rel="icon"><script src="unused.js"></script></head>' +
    '<main>offline</main><embed src="unused"><object data="unused"></object>'
  const blob = await projectArchive({ 'index.html': html })
  const zip = await JSZip.loadAsync(await blob.arrayBuffer())
  assert.deepEqual(Object.keys(zip.files).filter(name => !zip.files[name].dir).sort(), ['.editorconfig', 'index.html', 'source/index.html'])
  const offline = await zip.file('index.html')!.async('string')
  assert.match(offline, /<main>offline<\/main>/)
  assert.doesNotMatch(offline, /unused|<link/)
  assert.equal(await zip.file('source/index.html')!.async('string'), html)
})

test('storage shim preserves strings, enforces quota and cannot close its enclosing tag', () => {
  const messages: { kind: string; data: string }[] = []
  const window = { addEventListener() {} } as unknown as Window
  const parent = { postMessage: (value: typeof messages[number]) => messages.push(value) }
  const literal = '</script><b>hello</b>'
  const script = bootstrap('abc', JSON.stringify([['name', literal]]))
  assert.doesNotMatch(script, /<\/script>/i)
  // Only test the fixed host shim, never execute a generated application's code.
  runInNewContext(script, { window, parent, DOMException })
  const db = window.localStorage
  assert.equal(db.getItem('name'), literal)
  db.count = 5
  db.setItem('zero', '')
  assert.equal(db.getItem('zero'), '')
  assert.equal(db.getItem('count'), '5')
  assert.deepEqual(Object.keys(db), ['name', 'count', 'zero'])
  assert.throws(() => db.setItem('huge', 'x'.repeat(storageLimit)), /full/)
  assert.equal(db.length, 3)
  db.removeItem('name')
  assert.equal(db.key(0), 'count')
  assert.equal(db.getItem('name'), null)
  db.clear()
  assert.equal(messages.at(-1)?.data, '[]')
})

test('storage events are bound to the exact frame, token, opaque origin and project', () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const fake = new Map<string,string>()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: fake.get.bind(fake), setItem: fake.set.bind(fake), removeItem: fake.delete.bind(fake),
  } })
  try {
    const frame = {} as Window
    const snapshot = '[["counter","9"]]'
    const msg = { token: 't', kind: 'save', data: snapshot }
    const event = { source: frame, origin: 'null', data: msg }
    let error = ''
    const send = (o: unknown) => receiveFrame(o as MessageEvent, frame, 't', 'a', text => { error = text })
    send({ ...event, source: {} })
    send({ ...event, origin: 'https://other.invalid' })
    for (const data of ['null', '[["a",7]]', 'bad', 'x'.repeat(storageLimit+1)]) {
      send({ ...event, data: { ...msg, data } })
    }
    send({ ...event, data: { ...msg, token: 'stale' } })
    send({ ...event, data: { ...msg, kind: 'error', data: 123 } })
    send({ ...event, data: { ...msg, kind: 'unknown' } })
    assert.equal(error, '')
    assert.equal(fake.size, 0)
    fake.set(storageKey('a'), '[["broken"]]')
    assert.equal(readSnapshot('a'), '[]')
    send(event)
    assert.equal(readSnapshot('a'), snapshot)
    assert.equal(readSnapshot('b'), '[]')
    send({ ...event, data: { ...msg, kind: 'error', data: 'app failed' } })
    assert.equal(error, 'app failed')
    send({ ...event, data: { ...msg, kind: 'error', data: 'x'.repeat(1000) + 'private details' } })
    assert.equal(error, 'x'.repeat(1000))
    removeProjectStorage('a')
    assert.equal(fake.has(storageKey('a')), false)
  } finally {
    if (old) Object.defineProperty(globalThis, 'localStorage', old)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
})

test('private browsing falls back to empty storage and reports a safe save failure', t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'localStorage', old)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, get() { throw new Error('private details') },
  })
  const frame = {} as Window
  const event = { source: frame, origin: 'null', data: { token: 't', kind: 'save', data: '[]' } }
  const messages: string[] = []
  assert.equal(readSnapshot('blocked'), '[]')
  receiveFrame(event as MessageEvent, frame, 't', 'blocked', message => messages.push(message))
  assert.deepEqual(messages, ['浏览器存储不可用，本次预览数据无法保存。'])
  assert.doesNotThrow(() => removeProjectStorage('blocked'))
})
