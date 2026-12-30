import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AgentEvent, AgentInput } from '../../shared.js'
import { generate } from './index.js'
import { searchFiles } from './plugins/search-files.js'
import type { Completion, Provider } from './provider.js'
import { checkSize, validate } from './validate.js'

const path = 'app/index.tsx'
const screen = `import React from 'react'
import { View, Pressable, Text } from 'react-native'
export default function Screen() {
  const [count, setCount] = React.useState(0)
  return <View><Pressable onPress={() => setCount(count + 1)}><Text>Clicks: {count}</Text></Pressable></View>
}`
const files = { [path]: screen }
const web = { 'index.html': '<p>Web</p>' }
const input: AgentInput = { prompt: '制作计数器', target: 'expo', model: 'test', apiKey: '',
  baseURL: 'https://fixture.invalid', files: {}, signal: new AbortController().signal }
function call(name: string, args: object): Completion {
  return { text: '', tokens: 100, calls: [{
    id: 'tool', type: 'function', function: { name, arguments: JSON.stringify(args) },
  }] }
}
const save = (content = screen, find?: string, file = path) => call('save_project', {
  changes: [{ path: file, content, find }], reply: '点击计数', plan: ['绘制', '交互'], note: '计数器', keep: [],
})
function fixture(...steps: Completion[]) {
  const requests: Parameters<Provider['complete']>[0][] = []
  const events: AgentEvent[] = []
  const provider: Provider = {
    async complete(request) {
      requests.push(request)
      assert.ok(steps.length)
      return steps.shift()!
    },
  }
  return { provider, requests, events, emit: (e: AgentEvent) => events.push(e), tools: [searchFiles] }
}

test('Expo creates only the standalone screen with native prompt, scoped tools and TSX validation', async () => {
  const f = fixture(save())
  const result = await generate(input, f.emit, f)
  assert.deepEqual(result.files, files)
  const { messages, tools } = f.requests[0]
  assert.match(messages[0].content, /Expo/)
  assert.match(messages[0].content, /import React from 'react'/)
  assert.match(messages[0].content, /react-native/)
  assert.doesNotMatch(messages[0].content, /index\.html|app\.js|styles\.css|localStorage/)
  for (const name of ['read_files', 'search_files', 'save_project']) {
    const schema = JSON.stringify(tools.find(t => t.name === name)?.parameters)
    assert.match(schema, /app\/index\.tsx/)
    assert.doesNotMatch(schema, /index\.html|app\.js|styles\.css/)
  }
  assert.ok(f.events.some(e => e.type === 'tool' && e.name === 'validate_project' && /TSX/.test(e.detail)))
})

test('Expo plan uses a read-only native workspace and no checkpoint', async () => {
  const f = fixture(call('read_files', { paths: [path] }), call('propose_plan', { steps: ['查看计数状态', '修改按钮'] }))
  const result = await generate({ ...input, files, mode: 'plan' }, f.emit, f)
  assert.ok(result.proposal)
  assert.equal(result.state, null)
  assert.deepEqual(result.files, {})
  assert.match(f.requests[0].messages[0].content, /Expo/)
  assert.doesNotMatch(f.requests[0].messages[0].content, /网页应用|save_project/)
  assert.deepEqual(f.requests[0].tools.map(t => t.name).sort(), ['propose_plan', 'read_files'])
  assert.match(f.requests[1].messages.at(-1)!.content, /React.useState/)
})

test('Expo keyword search and targeted edits preserve the previous project', async () => {
  const f = fixture(call('search_files', { query: 'Clicks', path }), save('Score', 'Clicks'))
  const result = await generate({ ...input, files }, f.emit, f)
  assert.match(f.requests[1].messages.at(-1)!.content, /Clicks/)
  assert.equal(result.files[path], screen.replace('Clicks', 'Score'))
  assert.equal(files[path], screen)
})

test('native mode never runs an unadapted browser plugin', async () => {
  const f = fixture(call('inspect_structure', {}), save())
  let invoked = false
  await generate(input, f.emit, { provider: f.provider, tools: [{
    name: 'inspect_structure', description: 'browser only', parameters: {},
    run() { invoked = true; return 'should not run' },
  }] })
  assert.equal(invoked, false)
  assert.ok(!f.requests[0].tools.some(tool => tool.name === 'inspect_structure'))
  assert.match(f.requests[1].messages.at(-1)!.content, /Unknown tool/)
})

test('invalid TSX stays in the draft; the agent can repair it with a single find replacement', async () => {
  const f = fixture(save(screen.replace('useState(0)', 'useState(;)')), save('useState(0)', 'useState(;)'))
  const result = await generate(input, f.emit, f)
  assert.match(f.requests[1].messages.at(-1)!.content, /Draft updated but invalid/)
  assert.deepEqual(result.files, files)
  assert.equal(f.events.filter(e => e.type === 'tool' && e.name === 'validate_project').length, 1)
})

test('no target can switch drafts via save_project or read a mismatched project', async () => {
  const html = save(web['index.html'], undefined, 'index.html')
  const native = fixture(html, save())
  assert.deepEqual((await generate(input, native.emit, native)).files, files)
  for (const target of ['app', 'web'] as const) {
    const browser = fixture(save(), html)
    assert.deepEqual((await generate({ ...input, target }, browser.emit, browser)).files, web)
    assert.doesNotMatch(JSON.stringify(browser.requests[0].tools), /app\/index\.tsx/)
    await assert.rejects(generate({ ...input, target, files }, browser.emit, browser), /Unsupported/)
    assert.equal(browser.requests.length, 2)
  }
  await assert.rejects(generate({ ...input, files: web }, native.emit, native), /Unsupported/)
  assert.equal(native.requests.length, 2)
})

test('sharing infers native format while rejecting mixed, oversized and invalid screens', () => {
  validate(files)
  validate(web)
  assert.throws(() => checkSize({ ...web, ...files }))
  assert.throws(() => validate({ ...files, 'styles.css': '' }))
  checkSize({ [path]: 'x'.repeat(40000) })
  assert.throws(() => checkSize({ [path]: 'x'.repeat(40001) }), /exceeds/)
  assert.throws(() => validate(web, 'expo'), /Unsupported/)
  assert.throws(() => validate(files, 'web'), /Unsupported/)
  assert.throws(() => validate({ [path]: '' }))
  assert.throws(() => validate({ [path]: screen.replace('export default', '') }))
  assert.throws(() => validate({ [path]: screen.replace('react-native', 'unavailable-library') }))
})
