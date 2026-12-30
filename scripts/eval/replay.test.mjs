import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { longCases } from './long.mjs'

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'atoms-replay-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const dir = join(cwd, '.local/evals/demo')
  mkdirSync(dir, { recursive: true })
  const save = (name, files) => writeFileSync(join(dir, name + '.json'), JSON.stringify(files))
  const run = (code, ...args) => {
    const { PATH, HOME, CHROMIUM_PATH } = process.env
    const out = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), resolve('scripts/eval/replay.mjs'), ...args],
      { cwd, env: { PATH, HOME, CHROMIUM_PATH }, encoding: 'utf8', timeout: 20_000 })
    assert.equal(out.stderr, '')
    assert.equal(out.status, code, out.stdout)
    assert.doesNotMatch(out.stdout, /private|atoms-replay|stack|html|file:/i)
    return JSON.parse(out.stdout)
  }
  return { dir, save, run }
}

test('default replay checks the candidate inside the real opaque preview; a bad repair fails with sanitized diagnostics', t => {
  const { save, run } = fixture(t)
  const html = `<output id="n">0</output><button onclick="n.value++">加一</button>
    <button onclick="n.value=0">清零</button><script>if(self.origin!=='null') throw Error('private')</script>`
  save('counter-1-initial', { 'index.html': html })
  assert.deepEqual(run(0, 'demo', 'counter'), { issue: null, trace: {} })
  save('counter-5-repaired', { 'index.html': html + '<button title="private">加一</button>' })
  const failure = run(1, 'demo', 'counter', '5', 'repaired')
  assert.equal(failure.issue, 'interaction')
  assert.equal(failure.trace.oracle.kind, 'strict')
})

test('product seed replay reports its real runtime fault without requesting model repair', t => {
  const { save, run } = fixture(t)
  save('repair-1-seed', longCases.find(item => item.id === 'repair').seed)
  const failure = run(1, 'demo', 'repair', '1', 'seed')
  assert.equal(failure.issue, 'runtime')
  assert.equal(failure.trace.runtime.kind, 'TypeError')
})

test('invalid selectors, missing files, bad data and symlinks are input errors, not scores', t => {
  const { dir, save, run } = fixture(t)
  for (const args of [['../private', 'counter'], ['demo', '../private'], ['demo', 'counter', '6'],
    ['demo', 'counter', '1', '../private'], ['demo', 'counter', '1', 'initial', 'extra']]) {
    assert.deepEqual(run(2, ...args), { issue: 'arguments', trace: {} })
  }
  writeFileSync(join(dir, 'counter-1-initial.json'), '{private')
  save('list-1-initial', { 'index.html': 'private', '../other': 'private' })
  save('counter-2-initial', { 'index.html': '<p>private</p>' })
  symlinkSync('counter-2-initial.json', join(dir, 'vision-1-initial.json'))
  for (const id of ['counter', 'list', 'vision', 'memory']) {
    assert.deepEqual(run(2, 'demo', id), { issue: 'candidate', trace: {} })
  }
})
