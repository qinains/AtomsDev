import type { AgentEvent, AgentInput } from '../../shared.js'
import { AgentError } from './errors.js'

export type Emit = (event: AgentEvent) => void
export type ToolCall = {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}
export type Message =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string; images?: string[] }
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

export class HistoryRejected extends AgentError {
  constructor(status?: number) { super('history', status) }
}

export async function* events(body: ReadableStream<Uint8Array>) {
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
        if (data) {
          let event
          try { event = JSON.parse(data) } catch { throw new AgentError('malformed') }
          yield event
        }
      }
      if (done) return
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export async function requestStream(url: string, headers: Record<string, string>, body: unknown,
  signal: AbortSignal, customHeaders?: Record<string, string>): Promise<ReadableStream<Uint8Array>> {
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', signal,
    headers: { ...customHeaders, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  if (!response.ok || !response.body) {
    if (response.status === 400 || response.status === 422) {
      const error = await response.text()
      if (/messages?\[|invalid (chat )?history|tool_call_id|tool_use_id|no tool output found for function call/i.test(error)) {
        throw new HistoryRejected(response.status)
      }
    } else await response.body?.cancel().catch(() => {})
    throw new AgentError('provider', response.status)
  }
  return response.body
}

export function toolProgress(emit: Emit) {
  let lastStatus = 0
  let size = 0
  let sentPlan = false
  return (name: string, args: string, newChars: number) => {
    size += newChars
    // A complete first "plan" array can be displayed before the file payload arrives.
    if (!sentPlan && name === 'save_project') {
      const plan = /^\s*\{\s*"plan"\s*:\s*(\[[^\]]{1,1000}\])/.exec(args)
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

export function chatProvider({ baseURL, apiKey, model, headers, tokenField }: Pick<AgentInput,
  'baseURL' | 'apiKey' | 'model' | 'headers' | 'tokenField'>): Provider {
  const field = tokenField ?? (new URL(baseURL).hostname === 'api.openai.com' ? 'max_completion_tokens' : 'max_tokens')
  return {
    async complete({ messages, tools, maxTokens, emit, signal }) {
      const body = await requestStream(baseURL.replace(/\/+$/, '') + '/chat/completions',
        { Authorization: 'Bearer ' + apiKey }, {
          model, [field]: maxTokens, stream: true,
          messages: messages.map(row => row.role === 'user' && row.images?.length
            ? { role: row.role, content: [
              { type: 'text', text: row.content },
              ...row.images.map(url => ({ type: 'image_url', image_url: { url } })),
            ] } : row),
          stream_options: { include_usage: true },
          ...(model.startsWith('deepseek-') && { thinking: { type: 'disabled' } }),
          tools: tools.map(def => ({ type: 'function', function: def })),
        }, signal, headers)

      const calls: ToolCall[] = []
      let text = ''
      let tokens: number | undefined
      let finish = ''
      const progress = toolProgress(emit)
      for await (const event of events(body)) {
        if (!event || typeof event !== 'object') throw new AgentError('malformed')
        if (event.error) throw new AgentError('stream')
        if (event.usage) {
          const { prompt_tokens: input, completion_tokens: output } = event.usage
          const cached = event.usage.prompt_cache_hit_tokens ?? event.usage.prompt_tokens_details?.cached_tokens
          if (Number.isSafeInteger(input) && input >= 0 && Number.isSafeInteger(output) && output >= 0) {
            tokens = output
            emit({ type: 'usage', input, output,
              cached: Number.isSafeInteger(cached) && cached >= 0 && cached <= input ? cached : undefined })
          }
        }
        const choice = event.choices?.[0]
        if (choice?.finish_reason) finish = choice.finish_reason
        const delta = choice?.delta
        if ((delta?.content != null && typeof delta.content !== 'string') ||
            (delta?.tool_calls != null && !Array.isArray(delta.tool_calls))) throw new AgentError('malformed')
        if (delta?.content) {
          text += delta.content
          emit({ type: 'delta', text: delta.content })
        }
        for (const fragment of delta?.tool_calls ?? []) {
          if (!fragment || [fragment.id, fragment.function?.name, fragment.function?.arguments]
            .some(field => field != null && typeof field !== 'string')) throw new AgentError('malformed')
          const i = fragment.index ?? 0
          if (!Number.isInteger(i) || i < 0 || i >= 8) throw new AgentError('malformed')
          const call = calls[i] ??= { id: '', type: 'function', function: { name: '', arguments: '' } }
          call.id ||= fragment.id || ''
          const fn = call.function
          fn.name += fragment.function?.name || ''
          const part = fragment.function?.arguments ?? ''
          fn.arguments += part
          progress(fn.name, fn.arguments, part.length)
        }
      }
      if (!['stop', 'tool_calls', 'length'].includes(finish)) throw new AgentError('stream')
      if (finish !== 'length' && (new Set(calls.map(c => c.id)).size !== calls.length ||
          Array.from(calls).some(call => !call?.id || !call.function.name))) {
        throw new AgentError('malformed')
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
