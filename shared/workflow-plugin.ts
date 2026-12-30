import type { Mode } from '../shared.js'

export interface WorkflowPlugin {
  schema: 1
  command: string
  version: string
  name: string
  description: string
  mode: Mode
  template: string
  fields: Array<{ key: string; label: string; initial: string }>
}

const placeholder = /\{\{([a-z][a-z0-9_]{0,23})\}\}/g
const reserved = new Set(['plugin', 'plugins', 'install', 'help', 'goal'])
const invisible = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u202a-\u202e\u2066-\u2069\ufeff]/

function object(raw: unknown, keys: string[]): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length !== keys.length ||
      keys.some(key => !Object.hasOwn(raw, key))) throw Error('插件字段不匹配，仅支持：' + keys.join(', '))
  return raw as Record<string, unknown>
}

function text(value: unknown, name: string, limit: number, optional = false) {
  if (typeof value !== 'string' || value.length > limit || (!optional && !value.trim()) ||
      invisible.test(value) || (name !== 'template' && /[\t\n]/.test(value))) {
    throw Error(name + ' 必须是有效文本，最多 ' + limit + ' 字符。')
  }
  return value
}

export function renderPlugin(plugin: WorkflowPlugin, values: Record<string, string>) {
  const inputs = new Map(plugin.fields.map(field => [
    field.key, Object.hasOwn(values, field.key) ? text(values[field.key], field.label, 500, true) : field.initial,
  ]))
  // Only interpolate declared names once. Field values are text, not expressions.
  const draft = plugin.template.replace(placeholder, (_, key) => inputs.get(key)!)
  if (draft.length > 4000) throw Error('插件生成的草稿超过 4,000 字符，请缩短参数或模板。')
  return draft
}

export function parsePlugin(raw: unknown): WorkflowPlugin {
  const data = object(raw, ['schema', 'command', 'version', 'name', 'description', 'mode', 'template', 'fields'])
  const { schema, mode, fields } = data
  if (schema !== 1) throw Error('只支持 schema: 1 的工作流插件。')
  if (mode !== 'build' && mode !== 'plan' && mode !== 'goal') throw Error('mode 只能是 build、plan 或 goal。')
  const command = text(data.command, 'command', 24)
  if (!/^[a-z][a-z0-9-]{1,23}$/.test(command) || reserved.has(command)) {
    throw Error('命令需为 2–24 位，以小写字母开头，仅用小写字母、数字和短横线，不能使用保留命令。')
  }
  const version = text(data.version, 'version', 17)
  if (!/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version)) throw Error('版本应为三段数字，例如 1.0.0。')
  const template = text(data.template, 'template', 2000)
  if (!Array.isArray(fields) || fields.length > 4) throw Error('fields 需为数组，最多 4 个参数。')
  const keys = new Set<string>()
  const params = fields.map(raw => {
    const field = object(raw, ['key', 'label', 'initial'])
    const key = text(field.key, 'key', 24)
    if (!/^[a-z][a-z0-9_]{0,23}$/.test(key) || key === 'constructor' || keys.has(key)) {
      throw Error('参数名无效或重复：' + key)
    }
    keys.add(key)
    return { key, label: text(field.label, 'label', 30), initial: text(field.initial, 'initial', 200, true) }
  })
  const used = new Set(Array.from(template.matchAll(placeholder), match => match[1]))
  if (/\{\{\{|\}\}\}/.test(template) || /\{\{|\}\}/.test(template.replace(placeholder, ' ')) ||
      used.size !== keys.size || [...used].some(key => !keys.has(key))) {
    throw Error('模板内的 {{key}} 必须与参数列表一一对应，可重复使用。')
  }
  const plugin: WorkflowPlugin = { schema, command, version, mode, template, fields: params,
    name: text(data.name, 'name', 30), description: text(data.description, 'description', 120) }
  renderPlugin(plugin, {})
  return plugin
}
