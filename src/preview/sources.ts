import type { Files } from '../../shared.js'
import { renderers } from './render.js'

const editorConfig = `root = true

[*]
charset = utf-8
end_of_line = lf
insert_final_newline = true
indent_style = space
indent_size = 2
`

// The browser and the ZIP use the same path allowlist. Keep the scaffold
// lazy so the user's source is still available when a chunk fails to load.
export function projectSources(version: Files) {
  const plugin = renderers.find(item => item.supports(version))
  const template = plugin?.template
  const entry = template?.entry ?? 'source/index.html'
  const files: Files = { '.editorconfig': editorConfig }
  if (template) {
    files[entry] = version[entry]
  } else {
    for (const name of ['index.html', 'app.js', 'styles.css']) {
      if (typeof version[name] === 'string') files['source/' + name] = version[name]
    }
  }
  return { plugin, template, entry, files }
}
