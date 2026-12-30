import type { AgentEvent, AgentInput } from '../../shared.js'

export type Emit = (event: AgentEvent) => void
export type ToolCall = {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}
export type Message =
  | { role: 'user' | 'system'; content: string }
  | { role: 'assistant'; content: string; tool_calls?: ToolCall[] }
  | { role: 'tool'; content: string; tool_call_id: string }
export interface Definition {
  name: string
  description: string
  parameters: Record<string, unknown>
}
export interface Completion {
  text: string
  calls: ToolCall[]
  tokens?: number
  truncated?: boolean
}
export interface Provider {
  complete(request: {
    messages: Message[]
    tools: Definition[]
    maxTokens: number
    emit: Emit
    signal: AbortSignal
  }): Promise<Completion>
}

export class HistoryRejected extends Error {}

async function* events(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      const lines = buffer.split('\n')
      buffer = done ? '' : lines.pop()!
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') return
        if (data) yield JSON.parse(data)
      }
      if (done) return
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export function chatProvider({ baseURL, apiKey, model }: Pick<AgentInput, 'baseURL' | 'apiKey' | 'model'>): Provider {
  return {
    async complete({ messages, tools, maxTokens, emit, signal }) {
      const response = await fetch(baseURL.replace(/\/+$/, '') + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
        signal,
        redirect: 'error',
        body: JSON.stringify({
          model, messages, max_tokens: maxTokens, stream: true,
          stream_options: { include_usage: true },
          ...(model.startsWith('deepseek-') && { thinking: { type: 'disabled' } }),
          tools: tools.map(def => ({ type: 'function', function: def })),
        }),
      })
      if (!response.ok || !response.body) {
        if (response.status === 400 || response.status === 422) {
          const error = await response.text()
          if (/message(s)?\[|invalid (chat )?history|tool_call_id/i.test(error)) {
            throw new HistoryRejected('模型未接受当前工作上下文')
          }
        }
        throw new Error('生成服务暂不可用 (' + response.status + ')，请稍后重试')
      }

      const calls: ToolCall[] = []
      let text = ''
      let tokens: number | undefined
      let finish = ''
      let lastStatus = 0
      let size = 0
      let sentPlan = false
      for await (const event of events(response.body)) {
        if (event.error) throw new Error('生成流中断，请重新生成')
        if (event.usage) {
          const { prompt_tokens: input, completion_tokens: output, prompt_cache_hit_tokens: cached } = event.usage
          if (Number.isSafeInteger(input) && Number.isSafeInteger(output)) {
            tokens = output
            emit({ type: 'usage', input, output, cached })
          }
        }
        const choice = event.choices?.[0]
        if (choice?.finish_reason) finish = choice.finish_reason
        const delta = choice?.delta
        if (delta?.content) {
          text += delta.content
          emit({ type: 'delta', text: delta.content })
        }
        for (const fragment of delta?.tool_calls ?? []) {
          const i = fragment.index ?? 0
          if (!Number.isInteger(i) || i < 0 || i >= 8) throw new Error('工具批次超出限制')
          const call = calls[i] ??= { id: '', type: 'function', function: { name: '', arguments: '' } }
          call.id ||= fragment.id || ''
          const fn = call.function
          fn.name += fragment.function?.name || ''
          const part = fragment.function?.arguments ?? ''
          fn.arguments += part
          size += part.length
          // A complete first "plan" array can be displayed before the file payload arrives.
          if (!sentPlan && fn.name === 'save_project') {
            const plan = /^\s*\{\s*"plan"\s*:\s*(\[[^\]]{1,1000}\])/.exec(fn.arguments)
            if (plan) {
              try {
                const tasks = parsePlan(JSON.parse(plan[1]!))
                if (tasks.length) {
                  emit({ type: 'plan', tasks })
                  sentPlan = true
                }
              } catch { /* Wait for the complete tool call. */ }
            }
          }
          if (size - lastStatus >= 1000) {
            emit({ type: 'status', text: '正在编写应用 · 已生成 ' + size.toLocaleString('zh-CN') + ' 字符' })
            lastStatus = size
          }
        }
      }
      if (!finish || finish === 'content_filter') throw new Error('生成未完成，请精简需求后重试')
      if (finish !== 'length' && Array.from(calls).some(call => !call?.id || !call.function.name)) {
        throw new Error('工具调用不完整，请重试')
      }
      return { text, calls, tokens, truncated: finish === 'length' }
    },
  }
}

export function parsePlan(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((s): s is string => typeof s === 'string').slice(0, 5).map(s => s.slice(0, 100))
    : []
}
