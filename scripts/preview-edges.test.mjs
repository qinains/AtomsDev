import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'vite'

// Use real browser components without a project, API or model. Delayed plugins
// and unavailable Workers can then be isolated to a single test document.
const fixture = `
  import { createElement as h } from 'react'
  import { createRoot } from 'react-dom/client'
  import { flushSync } from 'react-dom'
  import { Preview, renderers, downloadProject } from '/src/preview/index.tsx'
  import { verifyGoal } from '/src/preview/goal.ts'
  import { ExpoStage } from '/src/ui/ExpoStage.tsx'
  import { Sources } from '/src/ui/Sources.tsx'
  const root = createRoot(document.querySelector('main'))
  const show = (Component, props) => flushSync(() => root.render(Component ? h(Component, props) : null))
  Object.assign(window, { show, Preview, Sources, ExpoStage, renderers, downloadProject, verifyGoal })
`
let browser, vite, cacheDir
before(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'preview-edges-'))
  vite = await createServer({
    cacheDir, server: { host: '127.0.0.1', port: 0, hmr: false }, appType: 'custom',
    plugins: [{
      name: 'preview-fixture',
      resolveId: id => id === '/fixture.js' ? id : null,
      load: id => id === '/fixture.js' ? fixture : null,
    }],
  })
  await vite.listen()
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
})
after(async () => {
  await browser?.close()
  await vite?.close()
  if (cacheDir) await rm(cacheDir, { recursive: true, force: true })
})

async function setup(t) {
  const page = await browser.newPage()
  page.setDefaultTimeout(7500)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  const origin = new URL(vite.resolvedUrls.local[0]).origin
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin || url.pathname.startsWith('/api/')) return route.abort()
    if (url.pathname !== '/') return route.continue()
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><main></main>' })
  })
  await page.goto(origin)
  await page.evaluate(async () => { await import('/fixture.js') })
  return page
}

test('malformed steps, driver exceptions and invalid documents fail with bounded reasons', async t => {
  const page = await setup(t)
  const results = await page.evaluate(async () => {
    const run = (source, action, target) => verifyGoal({ 'index.html': source },
      [{ title: 'Result', steps: [{ action, target }] }], new AbortController().signal)
    return Promise.all([
      run('<frameset></frameset>', 'visible', 'OK'),
      run('<p>OK</p>', 'visible', '  '),
      run('<p>OK</p>', 'unknown', 'OK'),
      run('<button>OK</button><script>document.querySelector("button").click=()=>{throw Error("private")}</script>', 'click', 'OK'),
    ])
  })
  assert.deepEqual(results.flat().map(f => f.status), ['fail','fail','fail','fail'])
  assert.deepEqual(results.flat().map(f => f.detail), [
    '第1步 预览加载失败', '第1步 未看到“  ”', '第1步 应用运行错误', '第1步 应用运行错误',
  ])
  assert.equal(await page.locator('iframe').count(), 0)
})

test('a damaged check snapshot fails once and ignores queued replies after teardown', async t => {
  const page = await setup(t)
  const reports = await page.evaluate(async () => {
    const progress = []
    window.addEventListener('message', event => {
      if (event.data?.kind !== 'goal') return
      const port = event.ports[0]
      port.addEventListener('message', () => {
        port.dispatchEvent(new MessageEvent('message', { data: { kind: 'save', data: 'invalid' } }))
      }, { once:true, capture:true })
    })
    await verifyGoal({ 'index.html': '<p>OK</p>' }, [{ title:'OK', steps:[{ action:'visible', target:'OK' }] }],
      new AbortController().signal, rows => progress.push(rows))
    return progress
  })
  assert.deepEqual(reports, [[{ status:'fail', detail:'第1步 测试存储异常' }]])
  assert.equal(await page.locator('iframe').count(), 0)
})

test('the formatter worker responds to both view modes and recovers after a malformed job', async t => {
  const page = await setup(t)
  const [formatted, failed, raw] = await page.evaluate(async () => {
    const worker = new Worker('/src/ui/source.worker.ts', { type:'module' })
    const job = payload => new Promise((resolve, reject) => {
      worker.onmessage = event => resolve(event.data)
      worker.onerror = event => reject(Error(event.message))
      worker.postMessage(payload)
    })
    try {
      return [
        await job({ path:'app.js', source:'let n=1', format:true }),
        await job({ source:'original', format:false }),
        await job({ path:'app.js', source:'let n=1', format:false }),
      ]
    } finally { worker.terminate() }
  })
  assert.match(formatted.value, /let n = 1/)
  assert.deepEqual(failed, { value:'original', failed:true })
  assert.equal(raw.value, 'let n=1')
  for (const result of [formatted, raw]) assert.equal(result.tokens.map(([,text]) => text).join(''), result.value)
})

test('source viewer keeps raw text if Workers are unavailable and adapts to viewport changes', async t => {
  const page = await setup(t)
  await page.evaluate(() => {
    delete window.Worker
    show(Sources, { files:{} })
  })
  await page.getByText('当前版本没有可查看的源码。').waitFor()
  await page.evaluate(() => show(Sources, { files:{'index.html':'<p>Original</p>'} }))
  await page.getByText('已显示原文').waitFor()
  assert.equal(await page.locator('code').textContent(), '<p>Original</p>')
  const tree = page.getByRole('navigation', { name:'项目文件' })
  await tree.waitFor()
  await page.setViewportSize({ width:360, height:720 })
  await tree.waitFor({ state:'hidden' })
  await page.setViewportSize({ width:1180, height:720 })
  await tree.waitFor()
  const copy = page.getByTitle('复制源码')
  await copy.click()
  await copy.getByText(/已复制|请手动复制/).waitFor()
  await copy.getByText('复制', { exact:true }).waitFor()
})

test('stale preview and source template loaders cannot replace a different project', async t => {
  const page = await setup(t)
  const text = await page.evaluate(async () => {
    const files = { 'example.txt':'Example' }
    const plugin = {
      id:'fixture', supports: f => !!f['example.txt'],
      template:{ entry:'example.txt' },
    }
    renderers.push(plugin)
    const views = []
    for (const Component of [Preview, Sources]) {
      for (const fail of [false, true]) {
        const job = Promise.withResolvers()
        if (Component === Preview) plugin.load = () => job.promise
        else plugin.template.files = () => job.promise
        show(Component, { files, projectId:'old' })
        views.push(document.querySelector('[role=status]').textContent)
        show(ExpoStage, { phone:true, width:'390px', heading:'Paused', status:'Waiting' })
        if (fail) job.reject(Error('offline'))
        else job.resolve(Component === Preview ? () => ({html:'stale'}) : {'stale.md':'stale'})
        await new Promise(resolve => requestAnimationFrame(resolve))
        views.push(document.querySelector('.expo-progress').textContent)
      }
    }
    show(ExpoStage, { phone:true, width:'390px', heading:'Updating', pending:true, children:'Current app' })
    return [...views, document.querySelector('.expo-caption [role=status]').textContent, document.querySelector('.frame').textContent]
  })
  assert.deepEqual(text.slice(0,8), [
    '正在加载预览…','PausedWaiting','正在加载预览…','PausedWaiting',
    '正在加载模板…','PausedWaiting','正在加载模板…','PausedWaiting',
  ])
  assert.equal(text[8], 'Updating')
  assert.match(text[9], /Current app/)
})

test('non-Error plugin exceptions use the fallback and detached frames no longer report errors', async t => {
  const page = await setup(t)
  const reports = await page.evaluate(() => {
    const errors = []
    renderers.push({ id:'fixture', supports:f=>!!f.invalid, render(){throw 'private'} })
    const open = files => show(Preview, { files, projectId:'unavailable', onError:error=>errors.push(error) })
    open({invalid:'broken'})
    open({'index.html':'OK'})
    document.querySelector('iframe').remove()
    window.dispatchEvent(new MessageEvent('message', { data:{ kind:'error', data:'stale' } }))
    return errors
  })
  assert.deepEqual(reports, ['无法加载预览。'])
})

test('ZIP download revokes the exact blob URL after the download grace period', async t => {
  const page = await setup(t)
  await page.clock.install()
  const download = page.waitForEvent('download')
  await page.evaluate(async () => {
    const revoke = URL.revokeObjectURL.bind(URL)
    window.revoked = []
    URL.revokeObjectURL = url => { revoked.push(url); revoke(url) }
    await downloadProject({ 'index.html':'<p>Example</p>' }, 'Example')
  })
  const file = await download
  assert.equal(file.suggestedFilename(), 'Example.zip')
  assert.deepEqual(await page.evaluate(() => revoked), [])
  await page.clock.fastForward(30_000)
  assert.deepEqual(await page.evaluate(() => revoked), [file.url()])
})
