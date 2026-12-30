import assert from 'node:assert/strict'
import test from 'node:test'
import { sourceTokens } from './sourceTokens.js'

test('syntax tokens preserve exact source, including literal text and entities', () => {
  for (const [file, value] of [
    ['index.htm', '<p title="demo">&lt;img&gt;</p><script>console.log(42)</script>'],
    ['app/index.tsx', 'const title: string = "你好";\nconst body = <Text>{title}</Text>'],
    ['config.cjs', 'module.exports = {title:"</code>"};\r\n'],
    ['package.json', '{"scripts":{"build":"vite"}}'],
    ['styles.css', 'p { color: lime; }'],
  ]) {
    const tokens = sourceTokens(file, value)!
    assert.ok(tokens.some(([classes])=>classes.startsWith('token ')))
    assert.equal(tokens.map(([,text])=>text).join(''), value)
  }
})

test('unknown and excessively large sources keep the plain text view', () => {
  assert.equal(sourceTokens('README.md', 'Hello'), undefined)
  assert.equal(sourceTokens('notes.js', 'x'.repeat(100_001)), undefined)
  assert.equal(sourceTokens('dense.js', 'x++;'.repeat(5000)), undefined)
})
