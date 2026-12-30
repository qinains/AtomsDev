import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { build } from 'esbuild'

// Test the AppProps boundary independently of disabled buttons. Only the two
// view components are replaced; React, IndexedDB and the controllers are real.
const origin = new URL(process.env.BASE_URL || 'http://127.0.0.1:17843').origin
const version = { id: 'v1', prompt: '初版', files: { 'index.html': '<p>OK</p>' }, events: [] }
const project = { id: 'project', name: '原项目', updatedAt: 1, versions: [version], currentId: version.id }
const budget = { id: 'checkpoint', expiresAt: Date.now() + 300_000, steps: 7, events: [] }
const paused = { paused: true, events: [], progress: { phase: 'planning', attempt: 0, checks: [] } }
let browser, bundle
before(async () => {
  const result = await build({
    entryPoints: ['src/main.tsx'], bundle: true, write: false, jsx: 'automatic', external: ['virtual:*', '*Template.js'],
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{
      name: 'controller-view',
      setup(build) {
        build.onLoad({ filter: /[/\\]ui[/\\](App|Shared)\.tsx$/ }, () => ({
          contents: 'export default function View(props) { window.view = props; return null }',
        }))
        build.onResolve({ filter: /\?raw$/ }, args => ({
          path: resolve(args.resolveDir, args.path.slice(0, -4)), namespace: 'raw',
        }))
        build.onLoad({ filter: /.*/, namespace: 'raw' }, async ({ path }) => ({
          contents: await readFile(path), loader: 'text',
        }))
      },
    }],
  })
  bundle = result.outputFiles[0].text
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
})
after(async () => browser?.close())

async function controller(t, { row, path = row ? '/#project' : '/', init, configFails, respond } = {}) {
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  const calls = [], errors = []
  page.on('pageerror', err => errors.push(err.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.route('**/*', route => {
    const req = route.request()
    if (req.isNavigationRequest()) return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (req.url() === origin + '/api/config') return configFails ? route.abort() :
      route.fulfill({ json: { model: 'offline', providers: [{ id: 'text', model: 'offline' }], defaultProvider: 'text' } })
    calls.push(req.method() + ' ' + new URL(req.url()).pathname)
    if (respond) return respond(route, calls.length)
    errors.push('Unexpected request: ' + calls.at(-1))
    return route.abort()
  })
  await page.goto(origin + path)
  if (row) await page.evaluate(entry => new Promise((ok, fail) => {
    const open = indexedDB.open('atomsdev.studio', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('projects', { keyPath: 'id' })
    open.onsuccess = () => {
      const tx = open.result.transaction('projects', 'readwrite')
      tx.objectStore('projects').add(entry)
      tx.oncomplete = () => { open.result.close(); ok() }
      tx.onabort = () => fail(tx.error)
    }
    open.onerror = () => fail(open.error)
  }), row)
  if (init) await page.evaluate(init)
  await page.addScriptTag({ content: bundle })
  await page.waitForFunction(() => window.view)
  if (!configFails && !path.startsWith('/s/')) await page.waitForFunction(() => view.defaultProvider === 'text')
  return { page, calls }
}

test('a failed local read is reported; a failed write preserves the draft without submitting a job', async t => {
  const { page, calls } = await controller(t, {
    configFails: true,
    init: () => {
      Storage.prototype.getItem = () => { throw Error('Storage disabled') }
      const original = IDBObjectStore.prototype.getAll
      IDBObjectStore.prototype.getAll = function () {
        const request = original.call(this)
        this.transaction.abort()
        return request
      }
      IDBObjectStore.prototype.put = function () { this.transaction.abort() }
    },
  })
  assert.match(await page.evaluate(() => view.error), /无法读取本地项目/)
  await page.evaluate(() => view.submit('保留输入'))
  await page.waitForFunction(() => view.error?.includes('无法保存到浏览器'))
  assert.equal(await page.evaluate(() => view.draft), '保留输入')
  assert.deepEqual(calls, [])
})

test('non-Error storage rejections show a readable message and leave the project intact', async t => {
  const { page } = await controller(t, { row: project })
  await page.evaluate(() => {
    indexedDB.open = () => { throw 'unavailable' }
    view.rename('project', '新项目')
  })
  await page.waitForFunction(() => view.error)
  assert.equal(await page.evaluate(() => view.error), '操作未完成，请重试。')
  assert.equal(await page.evaluate(() => view.project.name), project.name)
})

test('controller rejects invalid provider, prompt, offline dispatch and unsupported attachments before billing', async t => {
  const { page, calls } = await controller(t)
  await page.evaluate(() => {
    view.selectProvider('removed')
    view.submit('  ')
    view.submit('字'.repeat(4001))
  })
  await page.waitForFunction(() => view.error?.includes('4,000'))
  assert.equal(await page.evaluate(() => view.providerId), 'text')
  await page.context().setOffline(true)
  await page.evaluate(() => view.submit('离线草稿'))
  await page.waitForFunction(() => view.error?.includes('已离线'))
  await page.context().setOffline(false)
  await page.evaluate(() => view.setAttachments(Array(5).fill({ kind: 'text', name: 'a.txt', text: 'a' })))
  await page.waitForFunction(() => view.attachments.length === 5 && navigator.onLine)
  await page.evaluate(() => view.submit('文档'))
  await page.waitForFunction(() => view.error?.includes('4 个附件'))
  await page.evaluate(() => view.setAttachments([{ kind: 'image', name: 'a.png', dataURL: 'data:image/png;base64,AA==' }]))
  await page.waitForFunction(() => view.attachments.length === 1)
  await page.evaluate(() => view.submit('图片'))
  await page.waitForFunction(() => view.error?.includes('不支持图片'))
  assert.deepEqual(calls, [])
})

test('while generating, racing commands cannot change projects, edit metadata, restore or publish', async t => {
  const { page, calls } = await controller(t, {
    row: project,
    respond: r => r.fulfill({ status: 429, json: {} }),
  })
  const blocked = await page.evaluate(async () => {
    const before = view
    const sent = before.submit('修改')
    before.home()
    before.submit('双击')
    before.rename('project', '改名')
    before.remove('project')
    before.restore('v1')
    before.confirmGoal('v1', 0)
    before.watchChecks('v1', [])
    const result = await Promise.allSettled([before.publish(), before.revoke('missing')])
    await sent
    return result.map(item => item.reason.message)
  })
  assert.deepEqual(blocked, ['请等待构建完成。', '请等待构建完成。'])
  await page.waitForFunction(() => view.error?.includes('生成额度不足'))
  assert.equal(await page.evaluate(() => view.project.name), project.name)
  assert.equal(await page.evaluate(() => view.project.versions.length), 1)
  assert.deepEqual(calls, ['POST /api/generate'])
})

test('an existing share is reused without owner data; stale commands do not change the current version', async t => {
  const link = { id: 'snapshot', owner: 'private', expiresAt: budget.expiresAt, versionId: 'v1' }
  const { page } = await controller(t, { row: { ...project, links: [link] } })
  const existing = await page.evaluate(async () => {
    view.restore('v1')
    view.discardGoal()
    view.discardPlan()
    view.discardBudget()
    view.resumeGoal()
    await view.revoke('not-found')
    return view.publish()
  })
  assert.equal(existing.id, link.id)
  assert.equal('owner' in existing, false)
  assert.deepEqual(await page.evaluate(() => view.project.versions), [version])
})

test('a proposal requires an approval, including when initiated by another view', async t => {
  const { page, calls } = await controller(t, { row: { ...project, proposal: '给计数器加清零' } })
  await page.evaluate(() => view.restore('v1'))
  await page.waitForFunction(() => view.error?.includes('再恢复版本'))
  await page.evaluate(() => view.submit('/goal 临时想法'))
  await page.waitForFunction(() => view.error?.includes('再使用目标模式'))
  await page.evaluate(() => view.submit('直接构建'))
  await page.waitForFunction(() => view.reviewing)
  assert.deepEqual(calls, [])
})

test('an expired checkpoint blocks stale resume; deleting the project releases the checkpoint even offline', async t => {
  const { page, calls } = await controller(t, {
    row: { ...project, pending: '修改', budget: { ...budget, expiresAt: 1 } },
    respond: route => route.abort(),
  })
  await page.evaluate(() => view.submit('另一项'))
  await page.waitForFunction(() => view.error?.includes('请先从断点继续'))
  await page.evaluate(() => view.resumeBudget())
  await page.waitForFunction(() => view.error?.includes('断点已失效'))
  const request = page.waitForRequest(r => r.method() === 'DELETE')
  await page.evaluate(() => view.remove('project'))
  assert.equal((await request).headers()['x-checkpoint-id'], budget.id)
  await page.waitForFunction(() => !view.project && !view.projects.length && !location.hash)
  assert.deepEqual(calls, ['DELETE /api/generate'])
})

test('failed local mutations cannot remove a resumable goal or release its checkpoint', async t => {
  const { page, calls } = await controller(t, {
    row: { ...project, goalJob: paused, budget },
    init: () => {
      IDBObjectStore.prototype.put = IDBObjectStore.prototype.delete = function () { this.transaction.abort() }
    },
  })
  for (const action of ['discardBudget', 'remove']) {
    await page.evaluate(() => view.dismissError())
    await page.waitForFunction(() => !view.error)
    await page.evaluate(key => view[key]('project'), action)
    await page.waitForFunction(() => view.error?.includes('无法保存'))
    assert.equal(await page.evaluate(() => view.budget.id), budget.id)
  }
  assert.deepEqual(calls, [])
})

test('a project missing optional draft fields can still leave a paused task without generating', async t => {
  for (const extra of [{ budget }, {}]) {
    const { page, calls } = await controller(t, {
      row: { ...project, goalJob: paused, ...extra },
      respond: route => route.fulfill({ status: 204 }),
    })
    await page.evaluate(async () => view.budget ? view.discardBudget() : view.discardGoal('original'))
    await page.waitForFunction(() => !view.budget && !view.pausedGoal && view.mode === 'goal')
    assert.equal(await page.evaluate(() => view.draft), '')
    assert.ok(calls.every(call => call === 'DELETE /api/generate'))
  }
})

test('a mismatched planning response is not a version; the original draft remains available', async t => {
  const { page, calls } = await controller(t, {
    respond: r => r.fulfill({ body: JSON.stringify({ type: 'done', result: version }) + '\n' }),
  })
  await page.evaluate(() => view.setMode('plan'))
  await page.waitForFunction(() => view.mode === 'plan')
  await page.evaluate(() => view.submit('先规划'))
  await page.waitForFunction(() => view.error?.includes('未获得可用计划'))
  assert.equal(await page.evaluate(() => view.draft), '先规划')
  assert.equal(await page.evaluate(() => view.project.versions.length), 0)
  assert.deepEqual(calls, ['POST /api/generate'])
})

test('resuming a stopped local check does not send the candidate to a provider', async t => {
  const goalJob = { ...paused, candidate: { files: version.files, reply: '', state: null },
    progress: { phase: 'checking', attempt: 1, checks: [{ title: '看到结果', steps: [{ action: 'visible', target: 'OK' }] }] } }
  const { page, calls } = await controller(t, { row: { ...project, goalJob, pending: '确认结果' } })
  await page.evaluate(() => view.resumeGoal())
  await page.waitForFunction(() => view.current.goal || view.error)
  assert.equal(await page.evaluate(() => view.error ?? view.current.goal.phase), 'complete')
  assert.equal(await page.evaluate(() => view.project.versions.length), 2)
  assert.deepEqual(calls, [])
})

test('a goal continuation that expires in the stream returns to the paused state', async t => {
  const goalJob = { ...paused,
    progress: { phase: 'building', attempt: 1, checks: [{ title: '看到结果', steps: [{ action: 'visible', target: 'OK' }] }] } }
  const { page, calls } = await controller(t, {
    row: { ...project, goalJob, budget, pending: '继续修改', runMode: 'goal' },
    respond: r => r.fulfill({ body: JSON.stringify({ type: 'error', code: 'checkpoint_expired', message: '已到期' }) + '\n' }),
  })
  await page.evaluate(() => view.resumeBudget())
  await page.waitForFunction(() => view.budget?.invalid && view.pausedGoal)
  assert.equal(await page.evaluate(() => view.draft), '继续修改')
  assert.deepEqual(calls, ['POST /api/generate'])
})

test('a timed-out reconnection keeps the original run id for goals and budget continuations', async t => {
  for (const state of [{ goalJob: { ...paused, paused: false } }, { budget }]) {
    const { page, calls } = await controller(t, {
      row: { ...project, runId: 'original', pending: '接回任务', ...state },
      respond: async (route, n) => {
        assert.equal(route.request().headers()['x-run-id'], 'original')
        if (n === 2) await route.request().frame().page().clock.setFixedTime(new Date(Date.now() + 70_000))
        return route.fulfill({ status: 502, body: 'gateway' })
      },
    })
    await page.waitForFunction(() => view.error?.includes('连接未恢复') && !view.run)
    assert.equal(await page.evaluate(() => view.project.runId), 'original')
    assert.ok(await page.evaluate(() => view.pausedGoal || view.budgetReconnect))
    assert.deepEqual(calls, ['GET /api/generate', 'GET /api/generate'])
  }
})

test('a paused goal cannot be overwritten by a new prompt and survives a rejected discard', async t => {
  const { page, calls } = await controller(t, {
    row: { ...project, goalJob: paused, pending: '保留原始需求' },
    init: () => { IDBObjectStore.prototype.put = function () { this.transaction.abort() } },
  })
  await page.evaluate(() => view.submit('另一个需求'))
  await page.waitForFunction(() => view.error?.includes('请先继续或放弃'))
  await page.evaluate(() => view.discardGoal())
  await page.waitForFunction(() => view.error?.includes('无法保存'))
  assert.equal(await page.evaluate(() => view.draft), '保留原始需求')
  assert.deepEqual(calls, [])
})

test('a manual confirmation belongs only to its own version and cannot certify a failed check', async t => {
  const goal = { phase: 'incomplete', findings: [{ status: 'fail' }, { status: 'manual' }] }
  const { page } = await controller(t, {
    row: { ...project, versions: [version, { ...version, id: 'v2', goal }], currentId: 'v2' },
  })
  await page.evaluate(() => { view.confirmGoal('v2', 0); view.confirmGoal('v2', 1) })
  await page.waitForFunction(() => view.current.goal.confirmed)
  assert.deepEqual(await page.evaluate(() => view.current.goal.confirmed), [1])
  assert.equal(await page.evaluate(() => view.current.goal.phase), 'incomplete')
  assert.deepEqual(await page.evaluate(() => view.project.versions[0]), version)
})

test('no remix before loading a shared snapshot; double submission produces only one fetch', async t => {
  const path = '/s/' + 's'.repeat(24)
  const { page, calls } = await controller(t, {
    path,
    respond: (route, n) => n === 1 ? route.fulfill({ status: 401, json: {} })
      : route.fulfill({ json: { name: '作品', files: version.files, expiresAt: budget.expiresAt } }),
  })
  await page.waitForFunction(() => view.access)
  await page.evaluate(async () => {
    await view.remix()
    const enter = view.access.submit
    await Promise.all([enter('a'.repeat(22)), enter('a'.repeat(22))])
  })
  await page.waitForFunction(() => view.snapshot)
  assert.equal(new URL(page.url()).pathname, path)
  assert.deepEqual(calls, Array(2).fill('GET /api/shares/' + 's'.repeat(24)))
})
