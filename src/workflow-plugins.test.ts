import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { parsePlugin, renderPlugin } from '../shared/workflow-plugin.js'
import { pluginCommand } from './workflow-plugins.js'

const sample = {
  schema: 1, command: 'my-form', name: '表单', version: '1.0.0', description: '生成表单',
  mode: 'build', template: '制作 {{app}}，标题是 {{app}}。',
  fields: [{ key: 'app', label: '名称', initial: '问卷' }],
}

test('workflow manifests are pure, bounded data; substitutions are literal and never recursive', () => {
  const parsed = parsePlugin(sample)
  assert.deepEqual(parsed, sample)
  assert.notEqual(parsed.fields, sample.fields)
  assert.equal(renderPlugin(parsed, {}), '制作 问卷，标题是 问卷。')
  assert.equal(renderPlugin(parsed, { app: '$&{{x}}' }), '制作 $&{{x}}，标题是 $&{{x}}。')
  assert.throws(() => renderPlugin(parsed, { app: 'x'.repeat(501) }))
  assert.throws(() => renderPlugin({ ...parsed, template: '{{app}}'.repeat(9) }, { app: 'x'.repeat(500) }))
  assert.throws(() => renderPlugin(parsed, { app: 'a\u202eb' }))
  const plain = parsePlugin({ ...sample, fields: [], template: '一行\n二行' })
  assert.equal(renderPlugin(plain, {}), plain.template)
  for (const id of ['accessibility', 'launch']) {
    const item = parsePlugin(JSON.parse(readFileSync('public/plugins/' + id + '.json', 'utf8')))
    assert.equal(item.command, id)
    assert.ok(renderPlugin(item, {}).length)
  }
})

test('reject invalid, unrecognized or executable fields, ambiguous templates and command collisions', () => {
  const field = sample.fields[0]
  for (const bad of [null, [], false, {},
    ...[
      { schema: 2 }, { name: ' ' }, { name: 'x'.repeat(31) }, { name: 'a\nb' },
      { command: '/foo' }, { command: 'X' }, { command: 'plugin' }, { command: 'install' }, { command: 'goal' },
      { command: 'x' }, { command: ' aa' }, { command: 'a'.repeat(25) },
      { version: 'latest' }, { version: '1.0' }, { description: 123 }, { mode: 'shell' },
      { script: 'alert(1)' }, { url: 'https://example.net' }, { fields: [null] },
      { fields: 'name' }, { fields: Array(5).fill(field) }, { fields: [field,field] },
      { fields: [{ ...field, action: 'open' }] }, { fields: [{ ...field, key: 'constructor' }], template: '{{constructor}}' },
      { fields: [{ ...field, initial: 'a'.repeat(201) }] }, { fields: [{ ...field, key: '1' }] },
      { template: '{{unknown}}' }, { template: 'no arguments' }, { template: '{{app}' },
      { template: '{{app}}}}' }, { template: '{{{app}}}' }, { template: '{{app}}\u0000' },
      { template: 'x'.repeat(2001) }, { template: '{{app}}'.repeat(21), fields: [{ ...field, initial: 'a'.repeat(200) }] },
    ].map(changes => ({ ...sample, ...changes })),
  ]) assert.throws(() => parsePlugin(bad))
})

test('plugin commands reserve explicit slash syntax without intercepting text or file paths', () => {
  for (const draft of ['/插件', '/plugin', '/plugins']) assert.deepEqual(pluginCommand(draft), { kind: 'browse' })
  assert.deepEqual(pluginCommand(' /插件 制作表单\n增加名称 '), { kind: 'author', prompt: '制作表单\n增加名称' })
  assert.deepEqual(pluginCommand('/plugin list'), { kind: 'author', prompt: 'list' })
  assert.deepEqual(pluginCommand('/安装 /plugins/a.json'), { kind: 'install', url: '/plugins/a.json' })
  assert.deepEqual(pluginCommand('/install'), { kind: 'install', url: '' })
  assert.deepEqual(pluginCommand('/my-form 报名'), { kind: 'use', command: 'my-form', value: '报名' })
  assert.deepEqual(pluginCommand('/my-form'), { kind: 'use', command: 'my-form', value: '' })
  assert.equal(pluginCommand('/goal 做个计数器'), null)
  assert.deepEqual(pluginCommand('/goal-tracker'), { kind: 'use', command:'goal-tracker', value:'' })
  for (const text of ['输入 /plugin', '普通需求', '/usr/bin', 'https://example.org/', '/插件化开发']) {
    assert.equal(pluginCommand(text), null)
  }
})
