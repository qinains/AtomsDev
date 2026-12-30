import test from 'node:test'
import assert from 'node:assert/strict'
import type { AgentEvent, Files } from '../../shared.js'
import { WorkingHistory } from './history.js'
import { toolsFor } from './tools.js'

function fixture(files: Files, target: 'app' | 'expo' | 'react' = 'app') {
  const tool = toolsFor(target).find(t => t.name === 'read_files')!
  const events: AgentEvent[] = []
  const emit = (event: AgentEvent) => events.push(event)
  const workspace = { files, emit, signal: new AbortController().signal, history: new WorkingHistory(undefined, emit) }
  const read = async (args: object) => JSON.parse(await tool.run({ ...args }, workspace))
  return { read, events, schema: tool.parameters.properties as Record<string, unknown> }
}

test('read_files returns exact UTF-16 windows, reports ranges without contents, and handles EOF and missing files', async () => {
  const path = 'app.js'
  const secret = 'private source'
  const source = '🙂' + secret + '!'
  const { read, events, schema } = fixture({ [path]: source })
  const page = await read({ paths: [path, 'styles.css'], offset: 2, limit: secret.length })
  assert.deepEqual(page, [{ path, source: secret, nextOffset: 16 }, { path: 'styles.css', missing: true }])
  assert.deepEqual(await read({ paths: [path], offset: page[0].nextOffset, limit: 3 }), [{ path, source: '!' }])
  assert.deepEqual(await read({ paths: [path], offset: 100 }), [{ path, source: '' }])
  assert.match(JSON.stringify(events[0]), /app\.js.*2.*16.*14.*styles\.css/)
  assert.match(JSON.stringify(events[1]), /16.*17.*1 字符/)
  assert.match(JSON.stringify(events[2]), /17.*17.*0 字符/)
  assert.deepEqual(events.map(event => event.type === 'tool' && event.ranges), [
    [{ path, offset: 2, length: 14 }], [{ path, offset: 16, length: 1 }], [{ path, offset: 17, length: 0 }],
  ])
  assert.doesNotMatch(JSON.stringify(events), /private source/)
  assert.ok(schema.offset && schema.limit)
})

test('default pages save 70% of a 40k TSX read and resume without losing content; multi-file payloads stay bounded', async () => {
  const source = 'a'.repeat(12000) + 'b'.repeat(28000)
  for (const [target, path] of [['react', 'src/App.tsx'], ['expo', 'app/index.tsx']] as const) {
    const { read } = fixture({ [path]: source }, target)
    const [page] = await read({ paths: [path] })
    assert.equal(page.nextOffset, 12000)
    assert.equal(page.source.length, source.length * 0.3)
    const [tail] = await read({ paths: [path], offset: page.nextOffset, limit: 40000 })
    assert.equal(tail.nextOffset, undefined)
    assert.equal(page.source + tail.source, source)
  }
  const paths = ['index.html', 'styles.css', 'app.js']
  const { read } = fixture(Object.fromEntries(paths.map(path => [path, source.slice(0, 30000)])))
  const pages = await read({ paths, limit: 40000 })
  assert.equal(pages.length, 3)
  for (const page of pages) assert.equal(page.source.length, page.nextOffset)
  assert.ok(pages.reduce((n: number, p: {source: string}) => n + p.source.length, 0) <= 40000)
})

test('invalid range arguments do not silently fall back to reading the entire source', async () => {
  const { read, events } = fixture({ 'index.html': 'secret' })
  for (const options of [{ limit: 0 }, { limit: 40001 }, { limit: -1 }, { limit: 1.2 }, { limit: '1' },
    { offset: -1 }, { offset: 0.5 }, { offset: '0' }, { offset: Number.MAX_SAFE_INTEGER + 1 }]) {
    await assert.rejects(read({ paths: ['index.html'], ...options }), /offset|limit/)
  }
  assert.deepEqual(events, [])
})
