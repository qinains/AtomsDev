import { defaultTreeAdapter as dom, html, parse, serializeOuter, type DefaultTreeAdapterTypes } from 'parse5'
import type { Files } from '../../shared.js'
import { expo, react } from './tsx.js'

// Trusted renderers only translate files. Isolation, storage and export are
// shared policies, independent of which plugin supplied the application.
export interface Renderer {
  id: string
  supports(files: Files): boolean
  render(files: Files): { html: string; css?: string; js?: string }
  // For a heavy renderer, render() is only the static thumbnail.
  load?: () => Promise<Renderer['render']>
  template?: { entry: string; offline: string; files(): Promise<Files> }
}

export async function resolveRenderer(plugin: Renderer): Promise<Renderer> {
  const { load, ...base } = plugin
  return load ? { ...base, render: await load() } : base
}

export const renderers: readonly Renderer[] = [{
  id: 'html',
  supports: files => typeof files['index.html'] === 'string',
  render: files => ({ html: files['index.html'], css: files['styles.css'], js: files['app.js'] }),
}, expo, react]

type Element = DefaultTreeAdapterTypes.Element
type Mode = 'export' | 'thumbnail' | { bridge: string }

function node(name: string, attrs: Record<string, string> = {}, text?: string) {
  const el = dom.createElement(name, html.NS.HTML, Object.entries(attrs).map(([name, value]) => ({ name, value })))
  if (text) dom.insertText(el, text)
  return el
}

function inline(tag: 'style' | 'script', source: string) {
  // Preserve JS strings such as "</script>" when merging separate source files.
  return node(tag, {}, source.replace(new RegExp('</' + tag, 'gi'), match => '<\\/' + match.slice(2)))
}

function policy(thumbnail: boolean) {
  return [
    "default-src 'none'", "base-uri 'none'", "form-action 'none'", "object-src 'none'",
    "frame-src 'none'", "worker-src 'none'", "connect-src 'none'", "style-src 'unsafe-inline'",
    "img-src data: blob:", "media-src data: blob:", "font-src data:",
    thumbnail ? "script-src 'none'" : "script-src 'unsafe-inline'",
  ].join('; ')
}

export function renderDocument(files: Files, mode: Mode = 'export', plugins = renderers) {
  const renderer = plugins.find(plugin => plugin.supports(files))
  if (!renderer) throw new Error('暂不支持此项目格式，需要 index.html、app/index.tsx 或 src/App.tsx。')
  if (renderer.load && mode !== 'thumbnail') throw new Error('请先加载预览模块。')
  const source = renderer.render(files)
  const doc = parse(source.html)
  const root = doc.childNodes.find(dom.isElementNode)!
  const head = root.childNodes.find((el): el is Element => dom.isElementNode(el) && el.tagName === 'head')!
  const body = root.childNodes.find((el): el is Element => dom.isElementNode(el) && el.tagName === 'body')
  if (!body) throw new Error('预览需要标准 HTML 文档。')
  let css = source.css
  let js = mode === 'thumbnail' ? undefined : source.js

  // Normalize actual markup, not apparent tags in script strings. External
  // resources are not dependencies; app.js and styles.css are bundled once.
  const pending = [root]
  while (pending.length) {
    const el = pending.pop()!
    const attr = (name: string) => el.attrs.find(item => item.name === name)?.value
    const parent = el.parentNode!
    if (['link', 'base', 'iframe', 'object', 'embed'].includes(el.tagName) ||
        (el.tagName === 'meta' && attr('http-equiv') !== undefined)) {
      if (el.tagName === 'link' && css && /^(?:\.?\/)?styles\.css(?:[?#].*)?$/.test(attr('href') ?? '')) {
        dom.insertBefore(parent, inline('style', css), el)
        css = undefined
      }
      dom.detachNode(el)
    } else if (el.tagName === 'script' &&
        (mode === 'thumbnail' || attr('src') !== undefined || attr('href') !== undefined)) {
      if (js && /^(?:\.?\/)?app\.js(?:[?#].*)?$/.test(attr('src') ?? '') &&
          attr('defer') === undefined && parent !== head) {
        dom.insertBefore(parent, inline('script', js), el)
        js = undefined
      }
      dom.detachNode(el)
    } else {
      pending.push(...el.childNodes.filter(dom.isElementNode).reverse())
    }
  }
  if (css) dom.appendChild(head, inline('style', css))
  if (js) dom.appendChild(body, inline('script', js))
  const preface = [
    node('meta', { charset: 'utf-8' }),
    node('meta', { 'http-equiv': 'Content-Security-Policy', content: policy(mode === 'thumbnail') }),
    node('meta', { name: 'referrer', content: 'no-referrer' }),
  ]
  if (typeof mode === 'object') preface.push(inline('script', mode.bridge))
  head.childNodes.unshift(...preface)
  return '<!doctype html>' + serializeOuter(root)
}
