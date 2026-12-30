import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const docs = new Map()
const dir = process.env.ATOMS_COVERAGE_DIR
const save = data => writeFileSync(join(dir, randomUUID()+'.json'), JSON.stringify(data))

process.on('exit', () => {
  if (globalThis.__coverage__) save(globalThis.__coverage__)
  for (const data of docs.values()) save(data)
})

if (process.argv[1]?.endsWith('.test.mjs')) {
  const { chromium } = await import('playwright')
  const launch = chromium.launch.bind(chromium)
  chromium.launch = async options => {
    const browser = await launch(options)
    const create = browser.newContext.bind(browser)
    browser.newContext = async options => {
      const context = await create(options)
      context.on('console', message => {
        if (message.type() !== 'debug' || !message.text().startsWith('atoms-coverage:')) return
        const { id, counters } = JSON.parse(message.text().slice('atoms-coverage:'.length))
        docs.set(id, counters)
      })
      // A reload or a removed sandbox can destroy a realm before the test ends.
      // Keep just its last snapshot; never sum repeated samples of one document.
      await context.addInitScript(() => {
        const id = Math.random().toString(36)
        const debug = console.debug.bind(console)
        window.flushAtomsCoverage = () => {
          if (!window.__coverage__) return
          const counters = {}
          for (const [file, { s, f, b }] of Object.entries(window.__coverage__)) counters[file] = { s, f, b }
          debug('atoms-coverage:' + JSON.stringify({ id, counters }))
        }
        window.addEventListener('beforeunload', window.flushAtomsCoverage)
        window.addEventListener('pagehide', window.flushAtomsCoverage)
        setInterval(window.flushAtomsCoverage, self === top ? 300 : 120)
      })
      context.on('page', page => beforeLeaving(page, () => [page], ['goto', 'reload', 'close']))
      beforeLeaving(context, () => context.pages())
      return context
    }
    beforeLeaving(browser, () => browser.contexts().flatMap(c => c.pages()))
    return browser
  }
}

function beforeLeaving(target, pages, methods = ['close']) {
  for (const method of methods) {
    const original = target[method].bind(target)
    target[method] = async (...args) => {
      await Promise.all(pages().flatMap(page => page.frames().map(frame =>
        frame.evaluate(() => window.flushAtomsCoverage?.()).catch(() => {})
      )))
      return original(...args)
    }
  }
}
