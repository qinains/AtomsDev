import type { Files, GoalCheck } from '../../shared.js'
import type { WorkingHistory } from './history.js'
import { parsePlan, type Definition, type Emit } from './provider.js'
import { checkSize, pathsFor, validate } from './validate.js'

export interface Workspace {
  files: Files
  history: WorkingHistory
  emit: Emit
  signal: AbortSignal
  reply?: string
  checks?: GoalCheck[]
}

export interface ToolPlugin extends Definition {
  // HTML plugins must explicitly provide a compatible variant for other runtimes.
  expo?: ToolPlugin
  react?: ToolPlugin
  run(args: Record<string, unknown>, workspace: Workspace): string | Promise<string>
}

const text = { type: 'string' }
const keep = { type: 'array', items: { type: 'integer' }, description: 'Original IDs to retain, strictly increasing.' }
const note = { ...text, description: 'Updated memory (max 1200 characters): carry forward current decisions, exact UI contracts and deferred user requirements. No private reasoning or attachment contents.' }

const contextHistory: ToolPlugin = {
  name: 'context_history',
  description: 'List, search or read original history by id. Edit your working context by selecting complete blocks with keep and note. reset_edit restores all. Current request always stays.',
  parameters: {
    type: 'object',
    properties: {
      action: { ...text, enum: ['list', 'search', 'read', 'edit', 'reset_edit'] },
      query: text, id: { type: 'integer' }, keep, note,
    },
    required: ['action'],
  },
  run(args, { history }) { return history.manage(args) },
}

const readFiles = (paths: string[]): ToolPlugin => ({
  name: 'read_files',
  description: 'Read one or more files of the current draft. Optional offset is a character index into one file.',
  parameters: {
    type: 'object',
    properties: { paths: { type: 'array', items: { ...text, enum: paths } }, offset: { type: 'integer' } },
    required: ['paths'],
  },
  run(args, { files, emit }) {
    if (!Array.isArray(args.paths) || !args.paths.length || args.paths.length > paths.length ||
        !args.paths.every(p => paths.includes(p))) throw new Error('Use known paths')
    const offset = typeof args.offset === 'number' && Number.isSafeInteger(args.offset) && args.offset > 0 ? args.offset : 0
    const limit = Math.floor(40000 / args.paths.length)
    emit({ type: 'tool', name: 'read_files', detail: args.paths.join(', ') })
    return JSON.stringify(args.paths.map(path => {
      const source = files[path]
      return source === undefined ? { path, missing: true } :
        { path, source: source.slice(offset, offset + limit), nextOffset: source.length > offset + limit ? offset + limit : undefined }
    }))
  },
})

function patch(files: Files, changes: unknown, paths: string[]) {
  if (!Array.isArray(changes) || !changes.length || changes.length > 32) throw new Error('Provide 1 to 32 changes')
  const draft = { ...files }
  for (const change of changes) {
    if (!change || !paths.includes(change.path) || typeof change.content !== 'string') throw new Error('Invalid path or content')
    const { path, content, find } = change
    if (find === undefined || find === '') {
      draft[path] = content
    } else {
      const source = draft[path] ?? ''
      if (typeof find !== 'string' || source.indexOf(find) < 0 || source.indexOf(find) !== source.lastIndexOf(find)) {
        throw new Error('find must select exactly one literal in ' + path + '. Read it again. No changes applied.')
      }
      draft[path] = source.replace(find, () => content)
    }
    checkSize(draft)
  }
  return draft
}

const saveProject = (target: 'app' | 'expo' | 'react', priorIds: number[]): ToolPlugin => ({
  name: 'save_project',
  description: 'Finish with ONE atomic batch. Choose prior turn IDs to keep for later and summarize constraints. Each change writes a file or replaces one unique exact find substring. Preserve other files.',
  parameters: {
    type: 'object',
    properties: {
      plan: { type: 'array', items: text, description: 'First field. 2-4 very short implementation milestones.' },
      keep: {
        type: 'array', maxItems: priorIds.length,
        items: priorIds.length ? { type: 'integer', enum: priorIds } : { type: 'integer' },
        description: 'Select only relevant priorTurnIds, in increasing order. Exclude current request and tools. Use [] if none.',
      },
      note,
      changes: {
        type: 'array',
        items: {
          type: 'object',
          properties: { path: { ...text, enum: pathsFor(target) }, find: { ...text, description: 'Omit to write a whole file.' }, content: text },
          required: ['path', 'content'],
        },
      },
      reply: { ...text, description: 'Concise delivery message with a specific interaction to try. No markdown.' },
    },
    required: ['plan', 'keep', 'note', 'changes', 'reply'],
  },
  run(args, workspace) {
    const { emit, history } = workspace
    const paths = pathsFor(target)
    const tasks = parsePlan(args.plan)
    if (tasks.length) emit({ type: 'plan', tasks })
    const draft = patch(workspace.files, args.changes, paths)
    const modified = paths.filter(path => draft[path] !== workspace.files[path])
    if (modified.length) emit({ type: 'tool', name: 'save_project', detail: modified.join(', ') })
    workspace.files = draft
    const check = { app: '页面结构与脚本语法', expo: 'Expo TSX 组件与依赖', react: 'React TSX 组件与依赖' }[target]
    emit({ type: 'status', text: '正在检查' + check })
    try {
      validate(draft, target)
    } catch (error) {
      emit({ type: 'status', text: '发现代码问题，正在修复草稿' })
      throw new Error('Draft updated but invalid. Fix the draft via save_project: ' + (error as Error).message)
    }
    emit({ type: 'tool', name: 'validate_project', detail: check + '检查通过' })
    try {
      history.select(args.keep, args.note, 'memory')
    } catch {
      // Bad memory metadata must not discard an otherwise valid project.
      emit({ type: 'context', action: 'rejected', detail: '上下文引用无效，已保留原视图' })
    }
    workspace.reply = typeof args.reply === 'string' && args.reply.trim()
      ? args.reply.trim().slice(0, 800) : '应用已更新，可在预览区体验。'
    return 'Saved'
  },
})

export const toolsFor = (target: 'app' | 'expo' | 'react', priorIds: number[] = []): readonly ToolPlugin[] =>
  [contextHistory, readFiles(pathsFor(target)), saveProject(target, priorIds)]
export const coreTools = toolsFor('app')
