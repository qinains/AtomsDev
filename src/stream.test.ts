import assert from 'node:assert/strict'
import test from 'node:test'
import {generate} from './stream.js'

test('a disconnect during backoff postpones GET; transport cleanup cannot discard a completed response', async t => {
  const methods: string[] = []
  const events = new EventTarget()
  const online = Object.getOwnPropertyDescriptor(navigator, 'onLine')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: events })
  Object.defineProperty(navigator, 'onLine', { configurable: true, writable: true, value: true })
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window')
    if (online) Object.defineProperty(navigator, 'onLine', online)
    else Reflect.deleteProperty(navigator, 'onLine')
  })
  const cancel = t.mock.method(ReadableStreamDefaultReader.prototype, 'cancel', async () => {
    throw new Error('Already disconnected')
  })
  t.mock.method(globalThis, 'fetch', async (_url:string, init:RequestInit) => {
    methods.push(init.method!)
    if (methods.length === 1) throw Error('Gateway reset')
    assert.ok(navigator.onLine)
    return new Response('{"type":"done","result":{"reply":"finished"}}\n')
  })
  const statuses:string[]=[]
  const result = await generate('update', null, new AbortController().signal, event => {
    if (event.type !== 'status') return
    statuses.push(event.text)
    if (statuses.length === 1) Reflect.set(navigator, 'onLine', false)
    if (statuses.length === 2) queueMicrotask(() => {
      Reflect.set(navigator, 'onLine', true)
      events.dispatchEvent(new Event('online'))
    })
  }, { id: 'existing', resume: false })
  assert.match(statuses[1], /已离线/)
  assert.deepEqual(methods, ['POST','GET'])
  assert.equal(result.reply, 'finished')
  assert.equal(cancel.mock.callCount(), 1)
})
