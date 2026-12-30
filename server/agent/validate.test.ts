import assert from 'node:assert/strict'
import test from 'node:test'
import { checkSize, validate } from './validate.js'

const check = (html: string) => validate({ 'index.html': html })

test('only supported files with text sources fit the aggregate character limit', () => {
  const files = { 'index.html': 'x'.repeat(99999), 'app.js': '1' }
  checkSize(files)
  assert.throws(() => checkSize({ ...files, 'styles.css': 'a' }), /exceeds/)
  assert.throws(() => checkSize({ 'missing.txt': 'x' }), /Unsupported file/)
  assert.throws(() => checkSize(JSON.parse('{"index.html":42}')), /Unsupported file/)
  assert.throws(() => validate({ 'app.js': 'function f() {}' }), /Missing/)
  assert.throws(() => check('   '), /Missing/)
  assert.throws(() => check('<style>body{color:red}</style>'), /visible/)
  assert.throws(() => check('<body><!-- placeholder -->  <script type="application/json">{}</script></body>'), /visible/)
  check('<body>Ready</body>')
})

test('bundled local resources, inline SVG and inert JSON payloads are supported', () => {
  validate({
    'index.html': '<link rel="stylesheet" href="./styles.css"><button>Go</button><script src="/app.js"></script>',
    'app.js': 'document.onclick=()=>{}', 'styles.css': 'body { color: red }',
  })
  check('<svg><image href="#image"/></svg><img src="data:image/gif;base64,QQ=="><audio src="blob:sample"></audio>')
  check('<div>Ready</div><script type="application/json">{ "field": 1 }</script>')
  check('<script>document.body.innerText="dynamic"</script>')
})

test('scripts, styles, media and embedded documents requiring unavailable dependencies are rejected', () => {
  for (const resource of [
    '<script src="./missing.js"></script>', '<script src="app.js"></script>',
    '<script type="module">export const a=1</script>', '<link rel="stylesheet" href="external.css">',
    '<video src="movie.mp4"></video>', '<audio><source src="audio.mp3"></audio>',
    '<svg><image href="photo.png"/></svg>', '<iframe></iframe>', '<embed>', '<object></object>',
  ]) assert.throws(() => check('<main>Page</main>' + resource), /Unsupported|external|Embedded|classic/)
  assert.throws(() => check('<frameset></frameset>'), /Embedded/)
})

test('non-executable MIME strings and invalid inline handlers cannot satisfy button checks', () => {
  assert.throws(() => check('<button onclick="doSomething(">Run</button>'), /onclick/)
  assert.throws(() => check('<button onclick="// TODO">Run</button>'), /Buttons/)
  assert.throws(() => check('<button>Run</button><script type="text/not-javascript">start()</script>'), /Buttons/)
  check('<form onsubmit="return false"><button>Submit</button></form>')
  check('<button>Run</button><script type="TEXT/JAVASCRIPT">document.onclick = function(){}</script>')
})

test('reported values must stay accessible even when grouped with decorative graphics', () => {
  const value = '<span role="timer" aria-label="剩余时间">01:00</span>'
  assert.throws(() => check('<div aria-hidden="true"><div>' + value + '</div></div>'), /aria-hidden/)
  assert.throws(() => check('<div aria-hidden="TRUE" role="status">Ready</div>'), /aria-hidden/)
  check('<div aria-hidden="true"><svg></svg></div>' + value)
  check('<div hidden aria-hidden="true">' + value + '</div>')
  check('<div aria-hidden="false">' + value + '</div>')
})

test('only explicit quoted button contracts with extra visible fragments require disambiguation',()=>{
  const contract=(html:string,prompt='Use the "Save" button')=>validate({'index.html':html},'app',[prompt])
  const button='<button type="reset"><span>Save</span><span>24</span></button>'
  assert.throws(()=>contract(button),/aria-label/)
  contract(button,'Use a card titled "Save"')
  contract(button.replace('>24',' aria-hidden="true">24'))
  contract(button.replace('>24',' hidden>24'))
  contract(button.replace('type=', 'aria-labelledby="label" type='))
  contract('<button type="reset">Save</button>')
  contract('<button type="reset"><span>New</span><span>24</span></button>')
})

test('classic scripts share globals but not handler or function locals', () => {
  const html = '<button onclick="const clock=0">Go</button><script>let clock=0</script>'
  for (const script of ['const clock=1', 'function clock(){}', 'class clock {}', 'var clock=1']) {
    assert.throws(() => validate({ 'index.html': html, 'app.js': script }), /Duplicate global.*clock/)
  }
  assert.throws(() => check(html + '<script>let clock=2</script>'), /Duplicate global/)
  validate({ 'index.html': html, 'app.js': '(()=>{const clock=3})()' })
  check('<p>OK</p><script>var x=0</script><script>var x=1</script>')
  check('<p>OK</p><script>const [day] = dates; const {month} = calendar</script>')
  check(html + '<script type="application/json">{"clock":1}</script>')
})

test('invalid scripts and detached JS report source file names without running code', () => {
  assert.throws(() => check('<div>Page</div><script>let broken =</script>'), /index.html:/)
  assert.throws(() => validate({ 'index.html': '<div>Page</div>', 'app.js': 'return true' }), /app.js:/)
  check('<div>Page</div><script>throw new Error("never execute")</script>')
})
