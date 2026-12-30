import test from 'node:test'
import assert from 'node:assert/strict'
import { refractor } from 'refractor/core'
import { sourceTokens } from './sourceTokens.js'

test('nested grammar nodes without classes inherit styling but not arbitrary element attributes', t => {
  t.mock.method(refractor, 'highlight', () => ({
    type:'root', children:[{
      type:'element', tagName:'span', properties:{ className:['token','number'] },
      children:[{ type:'element', tagName:'em', properties:{ title:'hint' }, children:[{type:'text',value:'42'}] }],
    }],
  }))
  assert.deepEqual(sourceTokens('app.js', '42'), [['token number','42']])
})
