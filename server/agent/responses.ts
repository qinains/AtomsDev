import type { AgentInput } from '../../shared.js'
import { AgentError } from './errors.js'
import { events, requestStream, toolProgress, type Message, type Provider, type ToolCall } from './provider.js'

type Item = {
  type: string
  id?: string
  role?: string
  content?: { type: string; text?: string }[]
  encrypted_content?: string
  call_id?: string
  name?: string
  arguments?: string
}
type Replay = Map<string, { signature: string; items: Item[] }>

function project(messages: Message[], replay: Replay) {
  const input: object[] = []
  for (const row of messages) {
    if (row.role === 'user' && row.images?.length) {
      input.push({ role: row.role, content: [
        { type: 'input_text', text: row.content },
        ...row.images.map(image_url => ({ type: 'input_image', image_url })),
      ] })
      continue
    }
    if (row.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: row.tool_call_id, output: row.content })
      continue
    }
    if (row.role !== 'assistant' || !row.tool_calls?.length) {
      input.push({ role: row.role, content: row.content })
      continue
    }
    const saved = replay.get(row.tool_calls[0].id)
    if (saved && saved.signature === JSON.stringify([row.content, row.tool_calls])) {
      input.push(...saved.items)
      continue
    }
    if (row.content) input.push({ role: row.role, content: row.content })
    for (const call of row.tool_calls) {
      input.push({ type: 'function_call', call_id: call.id, ...call.function })
    }
  }
  return input
}

function outputCall(item: Item): ToolCall {
  const { call_id: id, name, arguments: args } = item
  if (typeof id !== 'string' || !id || typeof name !== 'string' || !name || typeof args !== 'string') {
    throw new AgentError('malformed')
  }
  return { type: 'function', id, function: { name, arguments: args } }
}

export function responsesProvider({ baseURL, apiKey, model, headers }: Pick<AgentInput, 'baseURL' | 'apiKey' | 'model' | 'headers'>): Provider {
  // One provider per generation. WorkingHistory clones and may fold entire
  // exchanges. Replay provider-only items only for an exact retained batch,
  // never in a tool result, durable checkpoint, event or previous_response_id.
  const replay: Replay = new Map()
  const deepseek = model.startsWith('deepseek-') && new URL(baseURL).hostname === 'api.deepseek.com'
  return {
    async complete({ messages, tools, maxTokens, emit, signal }) {
      signal.throwIfAborted()
      const body = await requestStream(baseURL.replace(/\/+$/, '') + '/responses', {
        Authorization: 'Bearer ' + apiKey,
      }, {
        model, stream: true, max_output_tokens: maxTokens,
        ...(deepseek ? { reasoning: { effort: 'none' } } : { store: false, include: ['reasoning.encrypted_content'] }),
        input: project(messages, replay),
        tools: tools.map(tool => ({ type: 'function', ...tool, strict: false })),
      }, signal, headers)
      const pending = new Map<number, Item>()
      const progress = toolProgress(emit)
      let text = ''
      for await (const event of events(body)) {
        signal.throwIfAborted()
        if (typeof event?.type !== 'string') throw new AgentError('malformed')
        const { type, output_index: index } = event
        if (type === 'error' || type === 'response.failed' || type === 'response.cancelled') throw new AgentError('stream')
        if (type === 'response.output_text.delta') {
          if (typeof event.delta !== 'string') throw new AgentError('malformed')
          text += event.delta
          emit({ type: 'delta', text: event.delta })
        }
        if (type === 'response.output_item.added' || type === 'response.output_item.done') {
          if (!Number.isSafeInteger(index) || index < 0 || index >= 64 || !event.item?.type) throw new AgentError('malformed')
          pending.set(index, event.item)
        }
        if (type === 'response.function_call_arguments.delta' || type === 'response.function_call_arguments.done') {
          const item = pending.get(index)
          const part = type.endsWith('.delta') ? event.delta : event.arguments
          if (item?.type !== 'function_call' || typeof part !== 'string' ||
              (event.item_id && item.id && event.item_id !== item.id)) throw new AgentError('malformed')
          const prior = item.arguments ?? ''
          item.arguments = type.endsWith('.delta') ? prior + part : part
          progress(item.name ?? '', item.arguments, Math.max(0, item.arguments.length - prior.length))
        }
        if (type !== 'response.completed' && type !== 'response.incomplete') continue
        const response = event.response
        if (!response || response.error) throw new AgentError('stream')
        const { input_tokens: input, output_tokens: output, input_tokens_details } = response.usage ?? {}
        const cached = input_tokens_details?.cached_tokens
        const tokens = Number.isSafeInteger(output) && output >= 0 ? output : undefined
        if (Number.isSafeInteger(input) && input >= 0 && tokens !== undefined) {
          emit({ type: 'usage', input, output: tokens,
            cached: Number.isSafeInteger(cached) && cached >= 0 && cached <= input ? cached : undefined })
        }
        if (type === 'response.incomplete' && response.incomplete_details?.reason === 'max_output_tokens') {
          return { text, tokens, calls: [], truncated: true }
        }
        if (type !== 'response.completed' || (response.status && response.status !== 'completed')) throw new AgentError('stream')
        // The terminal snapshot supersedes streamed fragments; some compatible
        // endpoints send only the item events, so keep an ordered fallback.
        const items: Item[] = response.output === undefined
          ? [...pending].sort(([a], [b]) => a - b).map(([, item]) => item)
          : response.output
        if (!Array.isArray(items) || items.length > 64 || items.some(item => !item?.type)) throw new AgentError('malformed')
        const calls = items.filter(item => item.type === 'function_call').map(outputCall)
        if (calls.length > 8 || new Set(calls.map(c => c.id)).size !== calls.length) throw new AgentError('malformed')
        const retained = items.filter(item => item.type === 'function_call' ||
          (item.type === 'reasoning' && typeof item.encrypted_content === 'string') ||
          (item.type === 'message' && item.role === 'assistant' && Array.isArray(item.content)))
        if (!text) {
          text = retained.filter(item => item.type === 'message').flatMap(item => item.content!)
            .map(part => part?.type === 'output_text' && typeof part.text === 'string' ? part.text : '').join('')
          if (text) emit({ type: 'delta', text })
        }
        if (calls.length) replay.set(calls[0].id, { signature: JSON.stringify([text, calls]), items: retained })
        return { text, tokens, calls }
      }
      throw new AgentError('stream')
    },
  }
}
