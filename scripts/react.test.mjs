import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import JSZip from 'jszip'
import {selectTarget} from './select-target.mjs'

const source = `import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Plus } from 'lucide-react'

export default function App() {
  const [name, setName] = useState<string>('')
  const [label, setLabel] = useState<string>('Waiting')
  return <main className="flex flex-col gap-4 p-6">
    <Card><CardContent>
      <Input aria-label="Task" value={name} onChange={event => setName(event.target.value)} />
      <Button onClick={() => setLabel(name)}><Plus />Add</Button>
      <output>{label}</output>
    </CardContent></Card>
  </main>
}`

async function exercise(app) {
  await app.getByText('Waiting', { exact: true }).waitFor()
  assert.equal(await app.locator('main').evaluate(el => getComputedStyle(el).display), 'flex')
  const add = app.getByRole('button', { name: 'Add' })
  await add.locator('svg').waitFor()
  await app.getByLabel('Task').fill('Interactive')
  await add.click()
  await app.locator('output').filter({ hasText: 'Interactive' }).waitFor()
}

test('React Web target renders typed hooks, local UI imports, icons and utilities; export keeps Vite and offline entrypoints', async t => {
  const origin = new URL(process.env.BASE_URL || 'http://127.0.0.1:17843').origin
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ serviceWorkers: 'block' })
  page.setDefaultTimeout(10_000)
  const errors = [], calls = []
  page.on('pageerror', err => errors.push(err.message))
  await page.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) {
      errors.push('Unexpected request: ' + url.origin)
      return route.abort()
    }
    if (url.pathname !== '/api/generate') return route.continue()
    if (request.method() !== 'POST') return route.abort()
    calls.push(request.postDataJSON())
    const result = { files: { 'src/App.tsx': source }, reply: 'Built', state: null }
    return route.fulfill({ contentType: 'application/x-ndjson', body: JSON.stringify({ type: 'done', result }) + '\n' })
  })
  await page.goto(origin)
  await selectTarget(page,'react')
  await page.locator('#idea').fill('Build a React task editor')
  await page.getByTitle('发送需求').click()
  await page.locator('.checkpoint').waitFor()
  assert.equal(calls[0].target, 'react')
  const frame = page.frameLocator('.stage iframe')
  await exercise(frame)
  assert.equal(await frame.locator('#root').evaluate(() => self.origin), 'null')
  assert.equal(await page.evaluate(() => 'AtomsWeb' in window), false)
  await page.reload()
  await exercise(frame)
  assert.equal(calls.length, 1)

  const download = page.waitForEvent('download')
  await page.getByTitle('下载源码').click()
  const zip = await JSZip.loadAsync(await readFile(await (await download).path()))
  assert.equal(await zip.file('src/App.tsx').async('string'), source)
  assert.match(await zip.file('index.html').async('string'), /src\/main\.tsx/)
  for (const name of [
    'src/main.tsx', 'src/index.css', 'src/lib/utils.ts', 'src/vite-env.d.ts', 'components.json',
    'vite.config.ts', 'postcss.config.cjs', 'tailwind.config.cjs', 'tsconfig.json', 'eslint.config.js', 'README.md',
    ...['button', 'card', 'input', 'badge', 'tabs'].map(name => 'src/components/ui/' + name + '.tsx'),
  ]) {
    assert.ok((await zip.file(name)?.async('string'))?.trim(), 'Missing React scaffold: ' + name)
  }
  const pkg = JSON.parse(await zip.file('package.json').async('string'))
  assert.ok(pkg.dependencies.react && pkg.dependencies['lucide-react'])
  await page.getByRole('button', { name: '代码', exact: true }).click()
  const sources = page.locator('.sources')
  await sources.getByTitle('查看原始源码').click()
  const tree = sources.getByRole('navigation', { name: '项目文件' })
  assert.equal(await tree.getByRole('button', { name: 'src', exact: true }).getAttribute('aria-expanded'), 'true')
  assert.equal(await tree.getByTitle('src/App.tsx', { exact: true }).getAttribute('aria-current'), 'true')
  for (const folder of ['components', 'ui']) {
    const item = tree.getByRole('button', { name: folder, exact: true })
    assert.equal(await item.getAttribute('aria-expanded'), 'false')
    await item.click()
  }
  for (const path of ['src/components/ui/button.tsx', 'package.json', 'src/main.tsx', 'src/App.tsx']) {
    const file = tree.getByRole('button', { name: path.split('/').at(-1), exact: true })
    await file.click()
    assert.equal(await file.getAttribute('title'), path)
    assert.equal(await file.getAttribute('aria-current'), 'true')
    assert.equal(await sources.locator('.source-path').textContent(), path)
    assert.equal(await sources.locator('pre code').textContent(), await zip.file(path).async('string'))
  }
  const html = await zip.file('offline.html').async('string')
  const url = origin + '/offline.html'
  await page.route('**/*', route => {
    if (route.request().url() === url) return route.fulfill({ contentType: 'text/html', body: html })
    errors.push('Offline entry requested a separate asset')
    return route.abort()
  })
  await page.goto(url)
  await exercise(page)
  assert.deepEqual(errors, [])
})
