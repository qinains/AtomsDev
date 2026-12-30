import type { ToolPlugin } from '../tools.js'
import { pathsFor } from '../validate.js'

const perFile = 5
const margin = 96

// Offsets are JS string indices, the same units read_files accepts.
const search = (paths: string[]): ToolPlugin => ({
  name: 'search_files',
  description: 'For targeted revisions, locate exact case-sensitive text in the current files before reading a whole file. Returns up to 5 excerpts per file with UTF-16 offsets; continue via path + offset using nextOffset.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', minLength: 1, maxLength: 200 },
      path: { type: 'string', enum: paths },
      offset: { type: 'integer', minimum: 0 },
    },
    required: ['query'],
  },
  run({ query, path, offset = 0 }, { files, emit }) {
    if (typeof query !== 'string' || !query.length || query.length > 200) throw new Error('Use 1-200 literal characters')
    if (path !== undefined && (typeof path !== 'string' || !paths.includes(path))) throw new Error('Unknown file')
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || (offset && !path)) {
      throw new Error('Use a nonnegative offset with one path')
    }

    const results = []
    let count = 0
    for (const name of path ? [path] : paths) {
      const source = files[name]
      if (!source) continue
      const matches = []
      let at = source.indexOf(query, offset)
      while (at >= 0 && matches.length < perFile) {
        const start = Math.max(0, at - margin)
        const excerpt = source.slice(start, at + query.length + margin)
        matches.push({ offset: at, start, excerpt })
        at = source.indexOf(query, at + query.length)
      }
      if (!matches.length) continue
      count += matches.length
      results.push({ path: name, matches, nextOffset: at >= 0 ? at : undefined })
    }
    emit({ type: 'tool', name: 'search_files', detail: '找到 ' + results.length + ' 个文件，返回 ' + count + ' 个片段' })
    return JSON.stringify(results)
  },
})

export const searchFiles: ToolPlugin = {
  ...search(pathsFor('app')), expo: search(pathsFor('expo')), react: search(pathsFor('react')),
}
