import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import JSZip from 'jszip'
import { clickPreview } from './preview-actions.mjs'

const origin = new URL(process.env.BASE_URL || 'http://127.0.0.1:17843').origin
const source = `import React, { useState } from 'react'
import { View, Text, Pressable, StyleSheet } from 'react-native'

export default function Counter() {
  const [count, setCount] = useState<number>(0)
  return <View style={styles.screen}>
    <Text>Count {count}</Text>
    <Pressable accessibilityRole="button" onPress={() => setCount(n => n + 1)}>
      <Text>Increase</Text>
    </Pressable>
  </View>
}
const styles = StyleSheet.create({ screen: { flex: 1, padding: 24 } })
`
const files = { 'app/index.tsx': source }

async function exercise(app) {
  await app.getByText('Count 0', { exact: true }).waitFor()
  await clickPreview(app, app.getByText('Increase', { exact: true }))
  await app.getByText('Count 1', { exact: true }).waitFor()
}

test('Expo target mounts TSX only in a sandbox, exports runnable web and native sources, and shares a fresh app', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const errors = [], calls = []
  async function tab() {
    const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(10_000)
    page.on('pageerror', e => errors.push(e.message))
    await page.route('**/*', route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== origin) {
        errors.push('Unexpected external request: ' + url.origin)
        return route.abort()
      }
      if (url.pathname !== '/api/generate') return route.continue()
      if (request.method() !== 'POST') return route.abort()
      calls.push(request.postDataJSON())
      return route.fulfill({ contentType: 'application/x-ndjson',
        body: JSON.stringify({ type: 'done', result: { files, reply: 'Counter ready', state: null } }) + '\n' })
    })
    return page
  }
  const page = await tab()
  await page.goto(origin)
  await page.getByRole('button',{name:'手机应用',exact:true}).click()
  await page.locator('#idea').fill('Make a native counter')
  await page.getByTitle('发送需求').click()
  await page.locator('.checkpoint').waitFor()
  assert.equal(calls[0].target, 'expo')
  const frame = page.locator('.stage iframe')
  const app = frame.contentFrame()
  await exercise(app)
  assert.equal(await frame.getAttribute('sandbox'), 'allow-scripts allow-forms')
  assert.equal(await app.locator('#root').evaluate(() => self.origin), 'null')
  assert.equal(await page.evaluate(() => 'AtomsExpo' in window), false)
  await page.getByRole('button', { name: '代码', exact: true }).click()
  const sources = page.locator('.sources')
  await sources.getByTitle('查看原始源码').click()
  const tree = sources.getByRole('navigation', { name: '项目文件' })
  const item = name => tree.getByRole('button', { name, exact: true })
  const code = sources.locator('pre code')
  assert.equal(await item('app').getAttribute('aria-expanded'), 'true')
  assert.equal(await item('index.tsx').getAttribute('title'), 'app/index.tsx')
  assert.equal(await item('index.tsx').getAttribute('aria-current'), 'true')
  assert.equal(await code.textContent(), source)
  await item('_layout.tsx').click()
  assert.equal(await sources.locator('.source-path').textContent(), 'app/_layout.tsx')
  const layout = await code.textContent()
  assert.equal(await item('.npmrc').count(), 0)
  await sources.getByTitle('显示隐藏文件').click()
  await item('.npmrc').click()
  const npmrc = await code.textContent()
  await sources.getByTitle('隐藏点文件').click()
  await item('.npmrc').waitFor({ state: 'hidden' })
  assert.equal(await sources.locator('.source-path').textContent(), 'app/index.tsx')
  assert.equal(await code.textContent(), source)
  await page.getByRole('button', { name: '预览', exact: true }).click()
  await app.getByText('Count 1', { exact: true }).waitFor()

  const download = page.waitForEvent('download')
  await page.getByTitle('下载源码').click()
  const zip = await JSZip.loadAsync(await readFile(await (await download).path()))
  assert.equal(await zip.file('app/index.tsx').async('string'), source)
  assert.equal(await zip.file('app/_layout.tsx').async('string'), layout)
  assert.equal(await zip.file('.npmrc').async('string'), npmrc)
  for (const name of ['app/_layout.tsx', 'app.json', 'tsconfig.json', 'eslint.config.js', '.npmrc', 'README.md']) {
    assert.ok((await zip.file(name)?.async('string'))?.trim(), 'Missing Expo scaffold: ' + name)
  }
  const pkg = JSON.parse(await zip.file('package.json').async('string'))
  for (const dep of ['expo', 'react', 'react-native']) assert.ok(pkg.dependencies[dep])
  const standalone = await zip.file('index.html').async('string')
  assert.doesNotMatch(standalone, /<script[^>]+\bsrc=|atomsdev:preview:v1:/i)
  const offline = await tab()
  await offline.route('**/*', route => {
    if (route.request().url() === origin + '/standalone.html') {
      return route.fulfill({ contentType: 'text/html', body: standalone })
    }
    errors.push('ZIP requested a separate asset')
    return route.abort()
  })
  await offline.goto(origin + '/standalone.html')
  await exercise(offline)

  await page.getByTitle('分享', { exact: true }).click()
  const publish = page.waitForRequest(r => r.method() === 'POST' && r.url() === origin + '/api/shares')
  await page.getByText('创建分享链接').click()
  assert.deepEqual((await publish).postDataJSON().files, files)
  const link = await page.locator('dialog .published input').inputValue()
  await page.keyboard.press('Escape')
  const guest = await tab()
  await guest.goto(link)
  await exercise(guest.frameLocator('iframe'))
  await guest.getByText('创建副本').click()
  await exercise(guest.frameLocator('.stage iframe'))
  await page.getByTitle('返回首页').click()
  const thumbnail = page.locator('.project-card iframe')
  await thumbnail.scrollIntoViewIfNeeded()
  assert.equal(await thumbnail.getAttribute('sandbox'), '')
  await thumbnail.contentFrame().getByText('手机应用',{exact:true}).waitFor()
  assert.equal(await thumbnail.contentFrame().locator('script').count(), 0)
  assert.equal(calls.length, 1)
  assert.deepEqual(errors, [])
})
