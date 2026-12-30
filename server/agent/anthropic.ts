import type { AgentInput } from '../../shared.js'
import { AgentError } from './errors.js'
import { events, requestStream, toolProgress, type Message, type Provider, type ToolCall } from './provider.js'

type Turn = { role: 'user' | 'assistant'; content: Record<string, unknown>[] }
type Block = { type: 'text' | 'thinking' | 'redacted_thinking'; text?: string; thinking?: string; signature?: string }
type Replay = Map<string, { signature: string; parts: (Block | ToolCall)[] }>

function toolUse(call: ToolCall) {
  let input
  try { input = JSON.parse(call.function.arguments) } catch { throw new AgentError('malformed') }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AgentError('malformed')
  return { type: 'tool_use', id: call.id, name: call.function.name, input }
}

function conversation(history: Message[], replay: Replay) {
  const system: string[] = []
  const messages: Turn[] = []
  for (const row of history) {
    if (row.role === 'system') {
      system.push(row.content)
      continue
    }
    // Consecutive tool results must be the first blocks of one user turn.
    const role = row.role === 'assistant' ? 'assistant' : 'user'
    if (messages.at(-1)?.role !== role) messages.push({ role, content: [] })
    const content = messages.at(-1)!.content
    if (row.role === 'tool') {
      content.push({ type: 'tool_result', tool_use_id: row.tool_call_id, content: row.content,
        ...(row.content.startsWith('Tool error:') && { is_error: true }) })
      continue
    }
    if (row.role === 'user' && row.images) {
      for (const url of row.images) {
        const parts = /^data:(image\/(?:png|jpeg));base64,(.+)$/.exec(url)
        if (!parts) throw new AgentError('malformed')
        content.push({ type: 'image', source: { type: 'base64', media_type: parts[1], data: parts[2] } })
      }
    }
    const calls = row.role === 'assistant' ? row.tool_calls : undefined
    const saved = calls?.length ? replay.get(calls[0].id) : undefined
    if (saved && saved.signature === JSON.stringify([row.content, calls])) {
      for (const part of saved.parts) content.push(part.type === 'function' ? toolUse(part) : part)
    } else {
      if (row.content) content.push({ type: 'text', text: row.content })
      for (const call of calls ?? []) content.push(toolUse(call))
    }
  }
  return { system: system.join('\n\n') || undefined, messages }
}

function count(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
}

export function anthropicProvider({ baseURL, apiKey, model, headers }: Pick<AgentInput, 'baseURL' | 'apiKey' | 'model' | 'headers'>): Provider {
  const flash = model === 'deepseek-flash' && new URL(baseURL).hostname === 'api.deepseek.com'
  // Claude requires the original signed blocks when returning tool results.
  // Only retain them inside this generation, never as history or UI events.
  const replay: Replay = new Map()
  return {
    async complete({ messages, maxTokens, tools, signal, emit }) {
      signal.throwIfAborted()
      const body = await requestStream(baseURL.replace(/\/+$/, '') + '/messages', {
        'x-api-key': apiKey, 'anthropic-version': '2023-06-01',
      }, {
        model, ...conversation(messages, replay), max_tokens: maxTokens, stream: true,
        ...(flash && { thinking: { type: 'disabled' } }),
        tools: tools.map(({ name, description, parameters }) => ({ name, description, input_schema: parameters })),
      }, signal, headers)
      const progress = toolProgress(emit)
      const calls: ToolCall[] = []
      const parts: (Block | ToolCall)[] = []
      let text = ''
      let started = false
      let stopped = false
      let reason = ''
      let index = 0
      let active: { block: Block; call?: ToolCall } | undefined
      let input: number | undefined
      let cached: number | undefined
      let tokens: number | undefined
      function append(part: unknown) {
        if (typeof part !== 'string') throw new AgentError('malformed')
        if (part) {
          text += part
          emit({ type: 'delta', text: part })
        }
      }

      for await (const event of events(body)) {
        signal.throwIfAborted()
        if (!event || typeof event.type !== 'string') throw new AgentError('malformed')
        if (event.type === 'error') throw new AgentError('stream')
        if (event.type === 'ping') continue
        if (event.type === 'message_start') {
          if (started) throw new AgentError('malformed')
          started = true
          const usage = event.message?.usage
          // Messages reports cache reads and writes separately from uncached input.
          const writes = usage?.cache_creation_input_tokens ?? 0
          cached = count(usage?.cache_read_input_tokens) ? usage.cache_read_input_tokens : undefined
          if (count(usage?.input_tokens) && count(writes)) input = usage.input_tokens + writes + (cached ?? 0)
          continue
        }
        if (!started) throw new AgentError('malformed')
        if (event.type === 'content_block_start') {
          const block = event.content_block
          if (active || reason || event.index !== index || typeof block?.type !== 'string') throw new AgentError('malformed')
          active = { block }
          if (['text', 'thinking', 'redacted_thinking'].includes(block.type)) parts.push(block)
          if (block.type === 'text') append(block.text ?? '')
          if (block.type === 'tool_use') {
            const { id, name, input = {} } = block
            if (typeof id !== 'string' || !id || typeof name !== 'string' || !name ||
                !input || typeof input !== 'object' || Array.isArray(input) ||
                calls.length >= 8 || calls.some(call => call.id === id)) throw new AgentError('malformed')
            active.call = { id, type: 'function', function: {
              name, arguments: Object.keys(input).length ? JSON.stringify(input) : '',
            } }
            calls.push(active.call)
            parts.push(active.call)
          }
        } else if (event.type === 'content_block_delta') {
          const part = event.delta
          if (!active || event.index !== index || typeof part?.type !== 'string') throw new AgentError('malformed')
          const block = active.block
          if (part.type === 'text_delta') {
            if (block.type !== 'text') throw new AgentError('malformed')
            append(part.text)
            block.text = (block.text ?? '') + part.text
          } else if (part.type === 'thinking_delta' || part.type === 'signature_delta') {
            const key = part.type === 'thinking_delta' ? 'thinking' : 'signature'
            if (block.type !== 'thinking' || typeof part[key] !== 'string') throw new AgentError('malformed')
            block[key] = (block[key] ?? '') + part[key]
          } else if (part.type === 'input_json_delta') {
            if (!active.call || typeof part.partial_json !== 'string') throw new AgentError('malformed')
            const fn = active.call.function
            fn.arguments += part.partial_json
            progress(fn.name, fn.arguments, part.partial_json.length)
          }
        } else if (event.type === 'content_block_stop') {
          if (!active || event.index !== index) throw new AgentError('malformed')
          if (active.call) active.call.function.arguments ||= '{}'
          active = undefined
          index++
        } else if (event.type === 'message_delta') {
          if (active) throw new AgentError('malformed')
          reason = event.delta?.stop_reason ?? reason
          if (count(event.usage?.output_tokens)) tokens = event.usage.output_tokens
        } else if (event.type === 'message_stop') {
          stopped = true
          break
        }
      }
      const truncated = reason === 'max_tokens' || reason === 'model_context_window_exceeded'
      const complete = calls.length ? reason === 'tool_use' : reason === 'end_turn' || reason === 'stop_sequence'
      if (!stopped || active || (!complete && !truncated)) throw new AgentError('stream')
      if (count(input) && count(tokens)) emit({ type: 'usage', input, output: tokens, cached })
      if (!truncated && calls.length && parts.some(p => p.type === 'thinking' || p.type === 'redacted_thinking')) {
        replay.set(calls[0].id, { signature: JSON.stringify([text, calls]), parts })
      }
      return { text, calls, tokens, truncated }
    },
  }
}
