import { parse as parseScript } from 'acorn'
import { parse, defaultTreeAdapter as dom } from 'parse5'
import type { Files } from '../../shared.js'

export const paths = ['index.html', 'styles.css', 'app.js']

export function checkSize(files: Files) {
  let total = 0
  for (const [path, source] of Object.entries(files)) {
    if (!paths.includes(path) || typeof source !== 'string') throw new Error('Unsupported file')
    total += source.length
  }
  if (total > 100_000) throw new Error('Project exceeds 100,000 characters')
}

function syntaxCheck(source: string, filename: string) {
  // Parsing must not execute project code, even when running under Bun.
  try {
    parseScript(source, { ecmaVersion: 'latest', sourceType: 'script' })
  } catch (e) {
    const error = e as Error & { pos?: number }
    const at = error.pos ?? 0
    throw new Error(filename + ': ' + error.message + ' near ' + source.slice(Math.max(0, at - 100), at + 100))
  }
}

export function validate(files: Files) {
  checkSize(files)
  if (!files['index.html']?.trim()) throw new Error('Missing index.html')
  const pending = parse(files['index.html']).childNodes.filter(dom.isElementNode)
  let hasBody = false
  while (pending.length) {
    const element = pending.pop()!
    const name = element.tagName
    const attr = (key: string) => element.attrs.find(a => a.name === key)?.value ?? ''
    const src = attr('src')
    if (name === 'body') hasBody = element.childNodes.some(n =>
      (dom.isElementNode(n) && !['script', 'style'].includes(n.tagName)) || (dom.isTextNode(n) && n.value.trim()))
    if (['iframe', 'embed', 'object', 'frameset'].includes(name)) throw new Error('Embedded documents are unavailable')
    if (name === 'script') {
      if (src && (!/^(?:\.?\/)?app\.js$/.test(src) || !files['app.js'])) throw new Error('Unsupported script ' + src.slice(0, 100))
      const type = attr('type').trim().toLowerCase()
      if (type === 'module') throw new Error('Use classic JS instead of modules')
      if (!src && (!type || /javascript|ecmascript/.test(type))) {
        syntaxCheck(element.childNodes.filter(dom.isTextNode).map(n => n.value).join(''), 'index.html')
      }
    } else if (name === 'link' && attr('rel') === 'stylesheet') {
      if (!/^(?:\.?\/)?styles\.css$/.test(attr('href')) || !files['styles.css']) throw new Error('Unsupported stylesheet')
    } else if (['img', 'source', 'audio', 'video', 'image'].includes(name)) {
      const url = src || attr('href')
      if (url && !/^(data:|blob:|#)/i.test(url)) throw new Error('Replace external media with inline SVG or data URI')
    }
    for (const child of element.childNodes) if (dom.isElementNode(child)) pending.push(child)
  }
  if (!hasBody && !files['app.js']?.trim()) throw new Error('Provide visible HTML in the body')
  if (files['app.js']) syntaxCheck(files['app.js'], 'app.js')
}
