import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AgentInput } from '../../shared.js'
import { generate } from './index.js'
import { searchFiles } from './plugins/search-files.js'
import type { Provider } from './provider.js'
import { checkSize, validate } from './validate.js'

const path = 'src/App.tsx'
const app = `import React from 'react'
import { Button } from '@/components/ui/button'
import { Plus } from 'lucide-react'
export default function App() {
  const [count, setCount] = React.useState(0)
  return <main className="p-4"><Button onClick={() => setCount(count + 1)}><Plus />Count: {count}</Button></main>
}`
const input: AgentInput = { prompt: '计数器', target: 'react', model: 'test', apiKey: '',
  baseURL: 'https://fixture.invalid', files: {}, signal: new AbortController().signal }
type Step = [string, object]
const save = (content = app, find?: string, file = path): Step => ['save_project', {
  changes: [{ path: file, content, find }], reply: '点击加号', plan: ['绘制', '交互'], note: '计数器', keep: [],
}]
function fixture(...steps: Step[]) {
  const requests: Parameters<Provider['complete']>[0][] = []
  const provider: Provider = {
    async complete(request) {
      requests.push(request)
      const [name, args] = steps.shift()!
      return { text: '', tokens: 100, calls: [{
        id: 'tool', type: 'function', function: { name, arguments: JSON.stringify(args) },
      }] }
    },
  }
  return { provider, requests, tools: [searchFiles] }
}

test('React build uses only src/App.tsx and advertises the installed web UI modules', async () => {
  const f = fixture(save())
  const result = await generate(input, () => {}, f)
  assert.deepEqual(result.files, { [path]: app })
  const { messages, tools } = f.requests[0]
  for (const word of ['React', 'Vite', 'Tailwind', 'shadcn', 'lucide-react', '@/components/ui/button', 'localStorage']) {
    assert.ok(messages[0].content.includes(word), word)
  }
  assert.doesNotMatch(messages[0].content, /react-native|index\.html|app\/index\.tsx/)
  for (const name of ['read_files', 'search_files', 'save_project']) {
    const schema = JSON.stringify(tools.find(t => t.name === name)?.parameters)
    assert.match(schema, /src\/App\.tsx/)
    assert.doesNotMatch(schema, /index\.html|app\/index\.tsx|styles\.css/)
  }
})

test('read-only React plan and targeted build use the same source, not a native screen', async () => {
  const current = { ...input, files: { [path]: app } }
  const f = fixture(['read_files', { paths: [path] }], ['propose_plan', { steps: ['查看按钮', '修改文字'] }])
  const plan = await generate({ ...current, mode: 'plan' }, () => {}, f)
  assert.match(f.requests[0].messages[0].content, /React/)
  assert.doesNotMatch(f.requests[0].messages[0].content, /Expo|save_project/)
  assert.match(f.requests[1].messages.at(-1)!.content, /lucide-react/)
  assert.equal(plan.state, null)
  const edit = fixture(['search_files', { path, query: 'Count:' }], save('Score:', 'Count:'))
  const result = await generate({ ...current, plan: plan.proposal }, () => {}, edit)
  assert.match(edit.requests[1].messages.at(-1)!.content, /Count:/)
  assert.equal(result.files[path], app.replace('Count:', 'Score:'))
  assert.equal(current.files[path], app)
})

test('React repairs a TSX compilation error without accepting a change of target', async () => {
  const f = fixture(save('<p>Wrong</p>', undefined, 'index.html'), save(app.replace('useState(0)', 'useState(;)')),
    save('useState(0)', 'useState(;)'))
  const result = await generate(input, () => {}, f)
  assert.deepEqual(result.files, { [path]: app })
  assert.match(f.requests[1].messages.at(-1)!.content, /Invalid path/)
  assert.match(f.requests[2].messages.at(-1)!.content, /Draft updated but invalid/)
})

test('React snapshots infer format with a 40k limit and reject unsupported imports or mixed files', () => {
  const files = { [path]: app }
  validate(files)
  checkSize({ [path]: 'x'.repeat(40000) })
  assert.throws(() => checkSize({ [path]: 'x'.repeat(40001) }), /exceeds/)
  for (const other of ['index.html', 'app/index.tsx', 'src/App.jsx']) {
    assert.throws(() => checkSize({ ...files, [other]: '' }))
    assert.throws(() => checkSize({ [other]: '' }, 'react'))
  }
  for (const other of ['expo', 'app', 'web'] as const) assert.throws(() => validate(files, other))
  assert.throws(() => validate({ [path]: app.replace('lucide-react', 'unavailable-library') }))
})
