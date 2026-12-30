import test from 'node:test'
import assert from 'node:assert/strict'
import { WorkingHistory } from '../history.js'
import { generate } from '../index.js'
import type { Provider } from '../provider.js'
import type { Workspace } from '../tools.js'
import { searchFiles } from './search-files.js'

function workspace(): Workspace {
  const emit = () => {}
  return {
    files: { 'index.html': '\u{1f642}.*'.repeat(7), 'app.js': '.*' + 'x'.repeat(1024), 'styles.css': 'xyz' },
    signal: new AbortController().signal,
    emit, history: new WorkingHistory(undefined, emit),
  }
}

test('literal matching is bounded, paginates by UTF-16 offsets and does not mutate files', async () => {
  const context = workspace()
  const original = { ...context.files }
  const [html, js] = JSON.parse(await searchFiles.run({ query: '.*' }, context))
  assert.equal(html.matches.length, 5)
  assert.equal(html.matches[0].offset, 2)
  assert.equal(html.nextOffset, 22)
  assert.equal(js.matches[0].excerpt.length, 98)
  const [tail] = JSON.parse(await searchFiles.run({ query: '.*', path: html.path, offset: html.nextOffset }, context))
  assert.equal(tail.matches[0].offset, 22)
  assert.equal(tail.matches.length, 2)
  assert.equal(tail.nextOffset, undefined)
  assert.equal(await searchFiles.run({ query: 'XYZ' }, context), '[]')
  assert.deepEqual(context.files, original)
})

test('invalid path, oversized query and unscoped offset are rejected before searching', () => {
  const context = workspace()
  for (const args of [
    { query: '' }, { query: 'a'.repeat(201) }, { query: 'x', path: '../foo' },
    { query: 'x', offset: 1 }, { query: 'x', path: 'app.js', offset: -1 },
  ]) assert.throws(() => searchFiles.run(args, context))
})

test('registered plugin can drive a targeted edit without a whole-file read', async () => {
  const provider: Provider = {
    async complete({ messages, tools }) {
      assert.ok(tools.some(t => t.name === 'search_files'))
      const last = messages.at(-1)!
      const save = last.role === 'tool'
      if (save) assert.match(last.content, /Pastel/)
      const args = save ? { changes: [{ path: 'index.html', find: 'Pastel', content: 'Bold' }] } : { query: 'Pastel' }
      return { text: '', tokens: 50, calls: [{
        id: save ? 'b' : 'a', type: 'function',
        function: { name: save ? 'save_project' : 'search_files', arguments: JSON.stringify(args) },
      }] }
    },
  }
  const result = await generate({
    prompt: 'Replace Pastel with Bold', apiKey: '', model: '', baseURL: '',
    files: { 'index.html': '<p>Pastel</p>' }, signal: new AbortController().signal,
  }, () => {}, { tools: [searchFiles], provider })
  assert.equal(result.files['index.html'], '<p>Bold</p>')
})
