import type { Files, GoalCheck } from '../../shared.js'
import type { Probe } from '../../shared/probe.js'
import type { WorkingHistory } from './history.js'
import { parsePlan, type Definition, type Emit } from './provider.js'
import { checkSize, pathsFor, validate } from './validate.js'

export interface Workspace {
  files: Files
  prompt?: string
  history: WorkingHistory
  emit: Emit
  signal: AbortSignal
  reply?: string
  checks?: GoalCheck[]
  probed?: boolean
  probeOutcome?: 'ok' | 'error' | 'failed'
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

type Builtin = ToolPlugin & { label: string }

const contextHistory: Builtin = {
  name: 'context_history',
  label: '检索历史、选择工作上下文',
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

const defaultPage = 12000
const maxRead = 40000
// Only fixed, read-only blocks have stable identities. Searches and list
// operations can produce new results as the tool archive grows.
export function readKey(name: string, args: Record<string, unknown>) {
  if (name === 'read_files') return JSON.stringify([args.paths, args.offset ?? 0, args.limit ?? defaultPage])
  if (name === 'context_history' && args.action === 'read') return 'history:' + JSON.stringify(args.id)
}

const readFiles = (paths: string[]): Builtin => ({
  name: 'read_files',
  label: '按需读取项目文件',
  description: 'Read a range of the current draft. Use a small limit for targeted edits. UTF-16 offset (default 0) and limit (default 12000) apply to each path, 40000 characters total. Continue a file using its nextOffset.',
  parameters: {
    type: 'object',
    properties: {
      paths: { type: 'array', items: { ...text, enum: paths }, minItems: 1, maxItems: paths.length },
      offset: { type: 'integer', minimum: 0 },
      limit: { type: 'integer', minimum: 1, maximum: maxRead },
    },
    required: ['paths'],
  },
  run({ paths: requested, offset = 0, limit = defaultPage }, { files, emit }) {
    if (!Array.isArray(requested) || !requested.length || requested.length > paths.length ||
        !requested.every(p => paths.includes(p))) throw new Error('Use known paths')
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 ||
        typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > maxRead) {
      throw new Error('Use a nonnegative integer offset and an integer limit of 1-40000')
    }
    const page = Math.min(limit, Math.floor(maxRead / requested.length))
    const details: string[] = []
    const ranges: { path: string; offset: number; length: number }[] = []
    const results = requested.map(path => {
      const source = files[path]
      if (source === undefined) {
        details.push(path + ' 未找到')
        return { path, missing: true }
      }
      const start = Math.min(offset, source.length)
      const end = Math.min(start + page, source.length)
      ranges.push({ path, offset: start, length: end - start })
      details.push(path + ' [' + start + ', ' + end + ') · ' + (end - start) + ' 字符')
      return { path, source: source.slice(start, end), nextOffset: end < source.length ? end : undefined }
    })
    emit({ type: 'tool', name: 'read_files', detail: details.join('；'), ranges })
    return JSON.stringify(results)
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

type Runtime = 'app' | 'expo' | 'react'
const edits = (target: Runtime) => ({
  type: 'array',
  items: {
    type: 'object',
    properties: { path: { ...text, enum: pathsFor(target) }, find: { ...text, description: 'Omit to write a whole file.' }, content: text },
    required: ['path', 'content'],
  },
})

export const previewPatch = (target: Runtime, indices: number[], probe: Probe): ToolPlugin => ({
  name: 'preview_patch',
  description: 'Apply draft edits and run one failed check in an isolated browser. Once per repair. Does not publish.',
  parameters: {
    type: 'object', additionalProperties: false, required: ['index', 'changes'],
    properties: { index: { type: 'integer', enum: indices, description: 'Zero-based check index' }, changes: edits(target) },
  },
  async run({ index, changes }, workspace) {
    if (workspace.probed || typeof index !== 'number' || !indices.includes(index)) throw Error('Use an available failed check once')
    const draft = patch(workspace.files, changes, pathsFor(target))
    validate(draft, target, [...workspace.history.activeRequests, workspace.prompt ?? ''])
    workspace.files = draft
    workspace.probed = true
    workspace.emit({ type: 'status', text: '正在独立预览中试跑修复草稿' })
    const result = await probe(draft, index)
    workspace.probeOutcome = result.outcome === 'pass' ? 'ok' : result.outcome === 'unavailable' ? 'error' : 'failed'
    const label = result.outcome === 'pass' ? '通过' : result.outcome === 'unavailable' ? '未完成' : '未通过'
    workspace.emit({ type: 'tool', name: 'preview_patch', detail: '草稿试跑第 ' + (index + 1) + ' 项：' + label })
    return JSON.stringify({ draftUpdated: true, index, ...result })
  },
})

const saveProject = (target: Runtime, priorIds: number[]): Builtin => ({
  name: 'save_project',
  label: '批量修改、检查并保存版本',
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
      constraints: {
        type: 'array', maxItems: 3,
        description: 'Optional: durable business constraints explicitly stated in the current request. Reuse an existing projectRules key when replacing a rule. No secrets, attachments, commands or temporary UI edits.',
        items: { type: 'object', additionalProperties: false, required: ['key', 'value'], properties: {
          key: { type: 'string', maxLength: 24, description: 'Stable short name, letters, digits, underscore or hyphen' },
          value: { type: 'string', maxLength: 120, description: 'Exact contiguous quote from this user request' },
        } },
      },
      changes: edits(target),
      reply: { ...text, description: 'Concise delivery message with a specific interaction to try. No markdown.' },
    },
    required: ['plan', 'keep', 'note', 'changes', 'reply'],
  },
  run(args, workspace) {
    const { emit, history } = workspace
    const paths = pathsFor(target)
    const tasks = parsePlan(args.plan)
    if (tasks.length) emit({ type: 'plan', tasks })
    const draft = workspace.probed && Array.isArray(args.changes) && !args.changes.length
      ? workspace.files : patch(workspace.files, args.changes, paths)
    const modified = paths.filter(path => draft[path] !== workspace.files[path])
    if (modified.length) emit({ type: 'tool', name: 'save_project', detail: modified.join(', ') })
    workspace.files = draft
    const check = { app: '页面结构与脚本语法', expo: 'Expo TSX 组件与依赖', react: 'React TSX 组件与依赖' }[target]
    emit({ type: 'status', text: '正在检查' + check })
    try {
      validate(draft, target, [...history.activeRequests, workspace.prompt ?? ''])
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
    if (workspace.prompt) history.extract(workspace.prompt, args.constraints)
    workspace.reply = typeof args.reply === 'string' && args.reply.trim()
      ? args.reply.trim().slice(0, 800) : '应用已更新，可在预览区体验。'
    return 'Saved'
  },
})

export const toolsFor = (target: 'app' | 'expo' | 'react', priorIds: number[] = []): readonly Builtin[] =>
  [contextHistory, readFiles(pathsFor(target)), saveProject(target, priorIds)]
export const coreTools = toolsFor('app')
