import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Load the browser API directly; these cases test the driver rather than the
// model or assistant workflow. Vite supplies the same virtual TSX runtimes.
let vite, browser, page, cacheDir
before(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'atoms-goal-'))
  vite = await createServer({ cacheDir, server: { host: '127.0.0.1', port: 0, hmr: false }, appType: 'custom' })
  await vite.listen()
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  page = await browser.newPage()
  const origin = new URL(vite.resolvedUrls.local[0]).origin
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin || url.pathname.startsWith('/api/')) return route.abort()
    if (url.pathname !== '/') return route.continue()
    return route.fulfill({ contentType: 'text/html',
      headers: { 'Content-Security-Policy': "frame-src 'none'; script-src 'self' 'unsafe-inline'" },
      body: '<!doctype html><body>Studio</body>' })
  })
  await page.goto(origin)
  await page.evaluate(async () => {
    window.verify = (await import('/src/preview/goal.ts')).verifyGoal
    localStorage.setItem('test', 'untouched')
  })
})
after(async () => {
  await browser?.close()
  await vite?.close()
  if (cacheDir) await rm(cacheDir, { recursive: true, force: true })
})

const check = (...steps) => ({ title: 'Behavior', steps })
const visible = target => ({ action: 'visible', target })
const click = target => ({ action: 'click', target })
const fill = (target, value) => ({ action: 'fill', target, value })
const absent = target => ({ action: 'absent', target })
const reload = { action: 'reload', target: '' }

async function verify(files, ...checks) {
  const { findings, reports } = await page.evaluate(async ([files, checks]) => {
    const reports = []
    const findings = await window.verify(files, checks, new AbortController().signal, rows => reports.push(rows))
    return { findings, reports }
  }, [files, checks])
  assert.equal(findings.length, checks.length)
  assert.deepEqual(reports, findings.map((_, i) => findings.slice(0, i + 1)))
  assert.equal(await page.locator('iframe').count(), 0)
  assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), { test: 'untouched' })
  return findings
}

test('module loading errors pause verification instead of generating repair findings', async () => {
  const pattern = '**/src/reactRuntime.*'
  await page.route(pattern, route => route.abort())
  try {
    await assert.rejects(verify({ 'src/App.tsx': 'irrelevant' }, check(visible('OK'))), /验收模块加载失败，请联网后继续目标。/)
  } finally {
    await page.unroute(pattern)
    await page.reload()
    await page.evaluate(async () => { window.verify = (await import('/src/preview/goal.ts')).verifyGoal })
  }
})

test('isolated check storage persists only across its own reload, empty steps stay manual', async () => {
  const files = { 'index.html': `<button onclick="save()">加一</button><output></output>
    <script>
      const out = document.querySelector('output')
      out.textContent = localStorage.getItem('test') || '0'
      function save(){ localStorage.test = out.textContent = String(Number(out.textContent)+1) }
    </script>` }
  const findings = await verify(files,
    check(visible('0'), click('加一'), reload, visible('1')),
    check(visible('0')), check(), check(visible('0'), click('加一'), absent('0')))
  assert.deepEqual(findings.map(f => f.status), ['pass', 'pass', 'manual', 'pass'], JSON.stringify(findings))
})

test('draft probes ignore unknown indices and distinguish an unsupported draft from an unavailable renderer', async () => {
  const outcomes = await page.evaluate(async () => {
    const { generate } = await import('/src/stream.ts')
    const original = window.fetch
    const feedback = []
    try {
      window.fetch = async (url, init) => {
        if (url.endsWith('/preview')) {
          feedback.push(JSON.parse(init.body))
          return new Response('{}')
        }
        const probe = { type: 'probe', index: 0, nonce: 'test', files: {} }
        return new Response([{ ...probe, index: 5 }, probe, { ...probe, files: null },
          { type: 'done', result: {} }].map(p => JSON.stringify(p) + '\n').join(''))
      }
      await generate('repair', null, new AbortController().signal, () => {}, {
        id: 'test', resume: false, mode: 'goal',
        goal: { checks: [{ title: 'check', steps: [{ action: 'visible', target: 'ok' }] }],
          findings: [{ status: 'fail', detail: 'missing' }] },
      })
    } finally { window.fetch = original }
    return feedback
  })
  assert.deepEqual(outcomes, [{ outcome: 'compile', completed: 0 }, { outcome: 'unavailable', completed: 0 }])
})

test('literal text targets ignore hidden UI and numeric prefixes; selectors are never interpreted', async () => {
  const files = { 'index.html': `<p>计数：10 次</p><p><span hidden>secret</span><span style="opacity:0">invisible</span></p>
    <button onclick="this.textContent='done'">[add]</button>` }
  const findings = await verify(files, check(visible('1')), check(visible('secret')), check(visible('invisible')),
    check(click('button'), visible('done')), check(click('[add]'), visible('done')))
  assert.deepEqual(findings.map(f => f.status), ['fail', 'fail', 'fail', 'fail', 'pass'], JSON.stringify(findings))
  assert.match(findings[3].detail, /第\s*1\s*步.*button/)
})

test('a filled field hides its placeholder; checks use literal input data rather than markup', async () => {
  const findings = await verify({ 'index.html': '<input placeholder="待填"><p>编辑中</p>' },
    check(visible('待填'), fill('待填', '</script><img src=x>'), absent('待填')))
  assert.equal(findings[0].status, 'pass', findings[0].detail)
})

test('form checks prefer exact actionable controls, submit values and complete words', async () => {
  const files = { 'index.html': `<form onsubmit="result.textContent='unsaved: 41; saved: '+this.note.value; return false">
      <textarea disabled aria-label="Note"></textarea><textarea name="note" aria-label="Note"></textarea>
      <button type="button" disabled>Save</button>
      <button type="button" style="pointer-events:none">Save</button>
      <button type="button">Save draft</button>
      <input type="submit" value="Save">
    </form><p id="result">unsaved: 41</p>
    <button onclick="result.textContent='unsaved: 41'">Reset</button>` }
  const findings = await verify(files, ...['saved', '1'].map(word => check(
    fill('Note', '1'), click('Save'), visible(word), click('Reset'), absent(word))))
  assert.deepEqual(findings.map(f => f.status), ['pass', 'pass'], JSON.stringify(findings))
})

test('manual-only checks need no renderer; unsupported projects cannot pass automated checks', async () => {
  const unknown = { 'readme.txt': 'OK' }
  const [manual] = await verify(unknown, check())
  assert.equal(manual.status, 'manual')
  const [failed] = await verify(unknown, check(visible('OK')))
  assert.deepEqual(failed, { status: 'fail', detail: '预览编译失败' })
})

test('runtime failures, blank pages, failed absence and compile errors expose only fixed reasons', async () => {
  for (const files of [
    { 'index.html': '<p>OK</p><script>throw Error("PRIVATE_CONTENT")</script>' },
    { 'index.html': '<div hidden>PRIVATE_CONTENT</div>' },
    { 'src/App.tsx': 'PRIVATE_CONTENT' },
  ]) {
    const [failure] = await verify(files, check(visible('OK')))
    assert.equal(failure.status, 'fail')
    assert.doesNotMatch(failure.detail, /PRIVATE_CONTENT/)
    assert.match(failure.detail, /错误|异常|空白|编译|失败/)
  }
  const [failure] = await verify({ 'index.html': '<button>Keep</button>' },
    check(visible('Keep'), click('Keep'), absent('Keep')))
  assert.equal(failure.status, 'fail')
  assert.match(failure.detail, /第\s*3\s*步/)
})

test('form fill uses controlled React fields, and RN Web pressable updates label', async () => {
  const react = { 'src/App.tsx': `import React,{useState} from 'react'
    export default function App() {
      const [input, setInput] = useState('')
      const [output, setOutput] = useState('Empty')
      return <main><input placeholder="任务" value={input} onChange={e=>setInput(e.target.value)}/>
        <button aria-label="新增" onClick={()=>setOutput('Saved: ' + input)}>+</button><output>{output}</output></main>
    }` }
  const [a] = await verify(react, check(fill('任务', 'Done'), click('新增'), visible('Saved: Done')))
  assert.equal(a.status, 'pass', a.detail)
  const expo = { 'app/index.tsx': `import React,{useState} from 'react'
    import {View, Pressable, Text} from 'react-native'
    export default function App() {
      const [n,setN]=useState(0)
      return <View><Text>Count {n}</Text><Pressable onPress={()=>setN(n+1)}><Text>增加</Text></Pressable></View>
    }` }
  const [b] = await verify(expo, check(visible('Count 0'), click('增加'), visible('Count 1')))
  assert.equal(b.status, 'pass', b.detail)
})

test('cancellation and a lost frame clean up all pending work', async () => {
  for (const action of ['cancel', 'lost']) {
    const result = await page.evaluate(async ([mode, check]) => {
      const controller = new AbortController()
      const pending = window.verify({ 'index.html': '<p>Wait</p>' }, [check], controller.signal)
      const deadline = performance.now() + 2000
      while (!document.querySelector('iframe') && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5))
      if (mode === 'cancel') controller.abort()
      else document.querySelector('iframe').remove()
      try { return (await pending)[0].status } catch (error) { return error.name }
    }, [action, check(visible('Missing'))])
    assert.equal(result, action === 'cancel' ? 'AbortError' : 'fail')
    assert.equal(await page.locator('iframe').count(), 0)
  }
})
