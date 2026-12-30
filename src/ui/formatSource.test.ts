import test from 'node:test'
import assert from 'node:assert/strict'
import { canFormat, formatSource } from './formatSource.js'

test('source preview formats generated and scaffold files without evaluating JavaScript', async () => {
  for (const [path, source, expected] of [
    ['src/App.tsx', 'export default function App(){return <div>OK</div>}', /\n  return <div>OK<\/div>;/],
    ['src/lib/utils.ts', 'const id=(n:number)=>n', /const id = \(n: number\) => n;/],
    ['app.js', 'throw Error("do not run")', /throw Error\("do not run"\);/],
    ['ui.jsx', 'const view=<p>ok</p>', /const view = <p>ok<\/p>;/],
    ['tailwind.config.cjs', 'module.exports={content:[]}', /module.exports = \{ content: \[\] \};/],
    ['config.mjs', 'export const id=1', /export const id = 1;/],
    ['styles.CSS', '.item{color:red}', /\n  color: red;/],
    ['package.json', '{"scripts":{"build":"vite"}}', /"build": "vite"/],
  ] as const) {
    assert.ok(canFormat(path), path)
    const formatted = await formatSource(path, source)
    assert.match(formatted, expected, path)
    assert.equal(await formatSource(path, formatted), formatted, path)
  }
})

test('HTML formats embedded JS and CSS while preserving text inside pre', async () => {
  const formatted = await formatSource('index.html', '<style>p{margin:0}</style><pre>one   two</pre><script>const x=1</script>')
  assert.match(formatted, /margin: 0;/)
  assert.match(formatted, /const x = 1;/)
  assert.match(formatted, /<pre>one   two<\/pre>/)
})

test('unknown files and parse errors return the exact original, never a partial rewrite', async () => {
  for (const path of ['README.md', '.editorconfig', '.npmrc', 'script.js.txt', 'html', 'src.ts/file', 'name.constructor']) {
    assert.equal(canFormat(path), false)
    assert.equal(await formatSource(path, '  original\r\n'), '  original\r\n')
  }
  for (const [path, invalid] of [
    ['app.js', '  const a=;\r\n'], ['src/App.tsx', 'const x=<div>'], ['package.json', '{"a":1,}'],
    ['styles.css', '.x {'], ['index.html', '<div></p>'],
  ]) assert.equal(await formatSource(path, invalid), invalid, path)
})
