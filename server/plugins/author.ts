import type { AgentInput, AgentResult } from '../../shared.js'
import { parsePlugin, type WorkflowPlugin } from '../../shared/workflow-plugin.js'
import { AgentError } from '../agent/errors.js'
import type { Definition, Emit, Provider } from '../agent/provider.js'

const instructions = `你是工作流插件设计助手，只生成可供用户审阅的一份声明式插件提案。仅调用一次 propose_plugin，不输出正文，不安装插件。
插件是可重复使用的应用生成提示词模板，不是代码或程序。按用户意图选择 build（直接构建）、plan（先规划）或 goal（按目标验收）。模板应是独立、清晰、可执行的产品需求，不包含网址、脚本、密钥或改变系统权限的指令。
command 用英文小写短名，不带斜杠，避开 plugin、plugins、install、help、goal。只为真正需要用户调整的值设置字段，最多四个，key 唯一，每个字段都必须在模板中用 {{key}} 引用，不能有未声明的变量或孤立双括号。无需参数时 fields 为空数组。使用用户的语言描述。`

const object = (properties: Record<string, unknown>) => ({
  type: 'object', additionalProperties: false, required: Object.keys(properties), properties,
})
const text = (maxLength: number, minLength = 1) => ({ type: 'string', minLength, maxLength })
const propose: Definition = {
  name: 'propose_plugin',
  description: 'Propose one reusable prompt template for manual review. Supply the plugin fields directly.',
  parameters: object({
    schema: { type: 'integer', enum: [1] },
    command: { ...text(24, 2), pattern: '^[a-z][a-z0-9-]{1,23}$' },
    version: { type: 'string', enum: ['1.0.0'] },
    name: text(30), description: text(120),
    mode: { type: 'string', enum: ['build', 'plan', 'goal'] },
    template: text(2000),
    fields: { type: 'array', maxItems: 4, items: object({
      key: { ...text(24), pattern: '^[a-z][a-z0-9_]{0,23}$' }, label: text(30), initial: text(200, 0),
    }) },
  }),
}

// This capability only parses a proposal. It never creates a workspace or
// dispatches a model-supplied tool name, even in a mixed response.
export async function authorPlugin(input: AgentInput, provider: Provider, emit: Emit): Promise<AgentResult> {
  const { prompt, signal } = input
  if (input.intent !== 'author-plugin' || !prompt.trim() || prompt.length > 4000 || Object.keys(input.files).length ||
      [input.state, input.attachments, input.goal, input.plan, input.mode, input.target].some(v => v !== undefined)) {
    throw new AgentError('validation')
  }
  let correction = ''
  for (let attempt = 0; attempt < 3; attempt++) {
    signal.throwIfAborted()
    emit({ type: 'status', text: attempt ? '正在修正插件格式' : '正在设计工作流插件' })
    let response
    try {
      response = await provider.complete({
        messages: [{ role: 'system', content: instructions + correction }, { role: 'user', content: prompt }],
        tools: [propose], signal, maxTokens: 2000,
        emit: event => { if (event.type === 'usage') emit(event) },
      })
    } catch (error) {
      signal.throwIfAborted()
      throw error instanceof AgentError ? error : new AgentError('stream')
    }
    signal.throwIfAborted()
    const fn = response.calls[0]?.function
    if (response.truncated || response.calls.length !== 1 || fn?.name !== propose.name) {
      correction = '\n只允许一次 propose_plugin，保持精简，提交完整参数。'
      continue
    }
    let plugin: WorkflowPlugin
    try {
      plugin = parsePlugin(JSON.parse(fn.arguments))
    } catch {
      correction = '\n上次提案未通过校验。检查 JSON、必填字段、命令名和模板变量，避免额外字段。'
      continue
    }
    if (plugin.version !== '1.0.0') {
      correction = '\n新插件的 version 必须是 1.0.0。'
      continue
    }
    emit({ type: 'tool', name: propose.name, detail: '插件提案已校验，等待用户确认' })
    return { plugin, files: {}, state: null, reply: '' }
  }
  throw new AgentError('validation')
}
