import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright'
import { tsImport } from 'tsx/esm/api'

// Only the model is scripted. Exercise the real transport in both directions.
test('a failed draft probe informs a correction in the same repair run, followed by independent acceptance', async t => {
  const { studioServer } = await tsImport('../server/http/app.ts', import.meta.url)
  const { providerRegistry } = await tsImport('../server/providers.ts', import.meta.url)
  const { RunLimits } = await tsImport('../server/http/limits.ts', import.meta.url)
  const { generate } = await tsImport('../server/agent/index.ts', import.meta.url)
  const checks = [{ title: '加一', steps: [{ action: 'click', target: '加一' }, { action: 'visible', target: '1' }] }]
  const path = 'index.html'
  const save = changes => ['save_project', { plan: [], changes, keep: [], note: '', reply: 'ok',
    constraints: [{ key: '计数', value: '点击加一后显示 1' }] }]
  const calls = []
  const provider = {
    async complete({ messages, tools, emit }) {
      emit({ type: 'usage', input: 250, output: 100 })
      const responses = [
        ['propose_goal', { checks, suggestion: '' }],
        save([{ path, content: '<p id="n">0</p><button onclick="document.getElementById(&quot;n&quot;).textContent=2">加一</button>' }]),
        ['preview_patch', { index: 0, changes: [{ path, find: '=2', content: '=3' }] }],
        save([{ path, find: '=3', content: '=1' }]),
      ]
      const [name, args] = responses[calls.length]
      calls.push({ messages, tools })
      return { text: '', tokens: 100, calls: [{ id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }
    },
  }
  const server = studioServer({
    providers: providerRegistry({ DEEPSEEK_API_KEY: 'fixture' }), timeout: 20000, trustProxy: false,
    limits: new RunLimits({ concurrent: 1, hourly: 3, daily: 3 }),
  }, (input, emit) => generate(input, emit, { provider }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const feedback = []
  page.on('request', req => {
    if (req.url().endsWith('/api/generate/preview')) feedback.push(req.postDataJSON())
  })
  await page.goto('http://127.0.0.1:' + server.address().port)
  await page.getByText('体验自动验收', { exact: true }).click()
  await page.locator('#idea').fill('点击加一后显示 1\n记住：初始值=0')
  await page.getByTitle('发送需求').click()
  await page.locator('.checkpoint').waitFor({ timeout: 25000 })
  assert.deepEqual(feedback, [{ outcome: 'missing', completed: 1 }])
  assert.deepEqual(calls.map(c => c.tools.some(t => t.name === 'preview_patch')), [false, false, true, false])
  assert.ok(calls[3].messages.some(m => m.role === 'tool' && m.content.includes('"outcome":"missing"')))
  assert.deepEqual(await page.locator('.goal-outcome').allTextContents(), ['通过'])
  assert.equal(await page.locator('body > iframe').count(), 0)
  await page.reload()
  await page.getByTitle('上下文', { exact: true }).click()
  await page.getByText('项目规则 · 2 / 12').click()
  await page.getByText('初始值 · 手动固定 · #1').waitFor()
  await page.getByText('计数 · AI 摘录 · #1').waitFor()
  await page.getByText('执行追踪 · 10 条').click()
  const trace = page.locator('.audit').last()
  assert.match(await trace.innerText(), /修复 #1 · 试跑草稿\s+未通过/)
  assert.match(await trace.innerText(), /输入 250 \/ 输出 100/)
  assert.match(await trace.innerText(), /目标验收 #1 · 浏览器检查\s+未通过/)
  assert.match(await trace.innerText(), /目标验收 #2 · 浏览器检查\s+完成/)
  assert.doesNotMatch(await trace.innerText(), /textContent|点击加一|记住/)
})
