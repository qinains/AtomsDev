import { parse as parseScript } from 'acorn'
import { parse, defaultTreeAdapter as dom } from 'parse5'
import { inferTarget, screens, type Files, type Target } from '../../shared.js'
import { compileScreen } from '../../shared/expo.js'
import { compileApp } from '../../shared/react.js'

const htmlPaths = ['index.html', 'styles.css', 'app.js']
const compilers = { expo: compileScreen, react: compileApp }
export const pathsFor = (target: Target): string[] => target === 'app' || target === 'web'
  ? htmlPaths : [screens[target]]

// Published snapshots have no requested mode; live generation pins it explicitly.
export function checkSize(files: Files, target = inferTarget(files)) {
  const paths = pathsFor(target)
  let total = 0
  for (const [path, source] of Object.entries(files)) {
    if (!paths.includes(path) || typeof source !== 'string') throw new Error('Unsupported file')
    total += source.length
  }
  const max = target === 'expo' || target === 'react' ? 40_000 : 100_000
  if (total > max) throw new Error('Project exceeds ' + max.toLocaleString('en-US') + ' characters')
}

function syntaxCheck(source: string, filename: string, globals?: Map<string, boolean>) {
  // Parsing must not execute project code, even when running under Bun.
  try {
    const ast = parseScript(source, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: !globals })
    // Separate classic scripts share the same global lexical environment.
    // Catch common duplicate declarations without evaluating generated code.
    if (globals) {
      const registerGlobal = (name: string, lexical: boolean) => {
        if (globals.has(name) && (lexical || globals.get(name))) throw new Error('Duplicate global: ' + name)
        globals.set(name, lexical)
      }
      for (const node of ast.body) {
        if (node.type === 'VariableDeclaration') {
          for (const { id } of node.declarations) if (id.type === 'Identifier') registerGlobal(id.name, node.kind !== 'var')
        } else if (node.type === 'ClassDeclaration' || node.type === 'FunctionDeclaration') {
          registerGlobal(node.id.name, node.type === 'ClassDeclaration')
        }
      }
    }
    return ast.body.some(node => node.type !== 'EmptyStatement' &&
      !(node.type === 'ExpressionStatement' && node.expression.type === 'Literal'))
  } catch (e) {
    const error = e as Error & { pos?: number }
    const at = error.pos ?? 0
    throw new Error(filename + ': ' + error.message + ' near ' + source.slice(Math.max(0, at - 100), at + 100))
  }
}

export function validate(files: Files, target = inferTarget(files), requests: string[] = []) {
  checkSize(files, target)
  if (target === 'expo' || target === 'react') {
    const path = screens[target]
    if (!files[path]?.trim()) throw new Error('Missing ' + path)
    compilers[target](files[path])
    return
  }
  if (!files['index.html']?.trim()) throw new Error('Missing index.html')
  // Only enforce explicitly named controls. Static fragments are a narrow
  // early warning; runtime names and behaviour still need browser checks.
  const labels = new Set<string>()
  for (const request of requests) {
    for (const match of request.matchAll(/[“「"]([^”」"\n]{1,60})[”」"](?:[，,]?\s*(?:加一个|添加一个)?同名)?\s*(?:按钮|button\b)/gi)) {
      labels.add(match[1].trim())
    }
  }
  const pending = parse(files['index.html']).childNodes.filter(dom.isElementNode)
    .map(element => ({ element, suppressed: false, concealed: false }))
  let hasBody = false
  let needsHandler = false
  const globals = new Map<string, boolean>()
  let hasLogic = files['app.js'] ? syntaxCheck(files['app.js'], 'app.js', globals) : false
  while (pending.length) {
    const entry = pending.pop()!
    const { element } = entry
    const name = element.tagName
    const attr = (key: string) => element.attrs.find(a => a.name === key)?.value ?? ''
    const src = attr('src')
    const suppressed = entry.suppressed || attr('aria-hidden').trim().toLowerCase() === 'true'
    const concealed = entry.concealed || element.attrs.some(a => a.name === 'hidden' || a.name === 'inert') ||
      /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(attr('style'))
    const role = attr('role').trim().toLowerCase()
    if (labels.size && name === 'button' && !suppressed && !concealed && !attr('aria-label') && !attr('aria-labelledby')) {
      const fragments = element.childNodes.flatMap(node => {
        if (dom.isTextNode(node)) return [node.value.trim()]
        if (!dom.isElementNode(node) || node.attrs.some(a => a.name === 'hidden' ||
          (a.name === 'aria-hidden' && a.value === 'true'))) return []
        return node.childNodes.filter(dom.isTextNode).map(n => n.value.trim())
      }).filter(Boolean)
      const label = fragments.find(text => labels.has(text))
      if (label && fragments.length > 1) {
        throw new Error('The button named ' + JSON.stringify(label) + ' has extra text. Set its exact aria-label and check other named buttons.')
      }
    }
    if (suppressed && !concealed && ['status', 'timer', 'alert', 'log', 'meter', 'progressbar'].includes(role)) {
      throw new Error('role=' + role + ' is inside aria-hidden. Hide only decorative graphics, not the live value or its ancestors.')
    }
    for (const { name: key, value } of element.attrs) {
      if (/^on[a-z]+$/.test(key) && value && syntaxCheck(value, 'index.html ' + key)) hasLogic = true
    }
    // Declarative controls (popover, dialog, native reset) work without JS.
    const type = attr('type').trim().toLowerCase()
    if ((name === 'button' || (name === 'input' && ['button', 'submit'].includes(type))) &&
        !element.attrs.some(a => ['disabled', 'popovertarget', 'commandfor'].includes(a.name)) &&
        type !== 'reset' && attr('formmethod') !== 'dialog') {
      let parent = element.parentNode
      while (parent && dom.isElementNode(parent) && parent.tagName !== 'form') parent = parent.parentNode
      const closesDialog = parent && dom.isElementNode(parent) &&
        parent.attrs.some(a => a.name === 'method' && a.value.toLowerCase() === 'dialog')
      if (!closesDialog) needsHandler = true
    }
    if (name === 'body') hasBody = element.childNodes.some(n =>
      (dom.isElementNode(n) && !['script', 'style'].includes(n.tagName)) || (dom.isTextNode(n) && n.value.trim()))
    if (['iframe', 'embed', 'object', 'frameset'].includes(name)) throw new Error('Embedded documents are unavailable')
    if (name === 'script') {
      if (src && (!/^(?:\.?\/)?app\.js$/.test(src) || !files['app.js'])) throw new Error('Unsupported script ' + src.slice(0, 100))
      if (type === 'module') throw new Error('Use classic JS instead of modules')
      if (!src && (!type || /^(text|application)\/(x-)?(javascript|ecmascript)$/.test(type))) {
        const code = element.childNodes.filter(dom.isTextNode).map(n => n.value).join('')
        if (syntaxCheck(code, 'index.html', globals)) hasLogic = true
      }
    } else if (name === 'link' && attr('rel') === 'stylesheet') {
      if (!/^(?:\.?\/)?styles\.css$/.test(attr('href')) || !files['styles.css']) throw new Error('Unsupported stylesheet')
    } else if (['img', 'source', 'audio', 'video', 'image'].includes(name)) {
      const url = src || attr('href')
      if (url && !/^(data:|blob:|#)/i.test(url)) throw new Error('Replace external media with inline SVG or data URI')
    }
    for (const child of element.childNodes) if (dom.isElementNode(child)) pending.push({ element: child, suppressed, concealed })
  }
  if (!hasBody && !hasLogic) throw new Error('Provide visible HTML in the body')
  if (needsHandler && !hasLogic) throw new Error('Buttons have no JS. Add app.js with working event handlers for the existing controls. Form handlers must prevent default submission.')
}
