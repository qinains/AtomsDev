import { refractor } from 'refractor/core'
import css from 'refractor/css'
import json from 'refractor/json'
import tsx from 'refractor/tsx'

// TSX also registers JSX, TypeScript, JavaScript and HTML.
for (const grammar of [tsx, css, json]) refractor.register(grammar)

export type SourceToken = [classes: string, text: string]

export function sourceTokens(path: string, value: string): SourceToken[] | undefined {
  const language = path.split('.').at(-1)!.toLowerCase().replace(/^[cm]([jt]s)$/, '$1').replace(/^htm$/, 'html')
  if (!refractor.registered(language) || value.length > 100_000) return
  const root = refractor.highlight(value, language)
  const tokens: SourceToken[] = []
  // Keep only text and syntax classes. Never mount markup or attributes from a project.
  function collect(nodes: typeof root.children, classes: string) {
    for (const node of nodes) {
      if (node.type === 'text') tokens.push([classes, node.value])
      if (node.type === 'element') {
        const names = node.properties.className
        collect(node.children, Array.isArray(names) ? names.join(' ') : classes)
      }
    }
  }
  collect(root.children, '')
  if (tokens.length <= 12_000 && tokens.map(([,text])=>text).join('') === value) return tokens
}
