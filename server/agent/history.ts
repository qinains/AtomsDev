// Adapted design: qinains/i.lninl.com crates/agent/src/folding/working.rs
// and Microsoft FreeHand's editable working context. IDs address complete
// exchanges, never individual call/result rows. Editing cannot replay tools.
import type { Emit, Message, ToolCall } from './provider.js'

interface Turn { id: number; request: string; reply: string }
type View = { keep: number[]; note: string }
type State = View & { turns: Turn[] }

const MAX_ARCHIVE = 24_000
const MAX_TURNS = 64

function ordered(ids: unknown, allowed: number[]): ids is number[] {
  return Array.isArray(ids) && ids.length <= allowed.length &&
    ids.every((id, i) => allowed.includes(id) && (!i || ids[i - 1] < id))
}

function restore(raw: unknown): State {
  const empty = { turns: [], keep: [], note: '' }
  if (!raw || typeof raw !== 'object') return empty
  const { turns, keep, note } = raw as State
  if (!Array.isArray(turns) || turns.length > MAX_TURNS ||
      typeof note !== 'string' || note.length > 1200) return empty
  let last = 0
  const clean: Turn[] = []
  for (const row of turns) {
    if (!row || !Number.isSafeInteger(row.id) || row.id <= last || row.id > 1e9 ||
        typeof row.request !== 'string' || row.request.length > 4000 ||
        typeof row.reply !== 'string' || row.reply.length > 800) return empty
    last = row.id
    // Whitelist text fields. Do not deserialize roles, files or tool calls.
    clean.push({ id: row.id, request: row.request, reply: row.reply })
  }
  if (!ordered(keep, clean.map(t => t.id)) || JSON.stringify(clean).length > MAX_ARCHIVE) return empty
  return { turns: clean, keep: [...keep], note }
}

export class WorkingHistory {
  private readonly turns: Turn[]
  private readonly batches = new Map<number, Message[]>()
  private view: View
  private pending?: View
  private readonly emit: Emit

  constructor(raw: unknown, emit: Emit) {
    const { turns, keep, note } = restore(raw)
    this.turns = turns
    this.view = { keep, note }
    this.emit = emit
  }

  private ids() {
    return [...this.turns.map(t => t.id), ...this.batches.keys()]
  }

  messages(system: string, current: string): Message[] {
    const { keep, note } = this.view
    const rows: Message[] = [{ role: 'system', content: system }]
    for (const turn of this.turns) {
      if (!keep.includes(turn.id)) continue
      rows.push({ role: 'user', content: turn.request }, { role: 'assistant', content: turn.reply })
    }
    const meta = { priorTurnIds: this.turns.map(t => t.id), activeIds: keep, memory: note }
    rows.push({ role: 'user', content: 'Workspace context: ' + JSON.stringify(meta) + '\nCurrent request: ' + current })
    // Providers may normalize a request in-place. Never give them archive references.
    for (const [id, batch] of this.batches) if (keep.includes(id)) rows.push(...structuredClone(batch))
    return rows
  }

  append(text: string, calls: ToolCall[], results: string[]) {
    if (calls.length !== results.length || new Set(calls.map(c => c.id)).size !== calls.length) {
      throw new Error('工具调用记录不完整')
    }
    const id = (this.ids().at(-1) ?? 0) + 1
    const batch: Message[] = [{ role: 'assistant', content: text, ...(calls.length && { tool_calls: structuredClone(calls) }) }]
    calls.forEach((c, i) => batch.push({ role: 'tool', tool_call_id: c.id, content: results[i]! }))
    this.batches.set(id, batch)
    this.view.keep.push(id)
    // Rollback restores the prior selection but preserves fresh evidence.
    this.pending?.keep.push(id)
  }

  select(keep: unknown, note: unknown, save = false) {
    const allowed = save ? this.turns.map(t => t.id) : this.ids()
    if (keep !== undefined && !ordered(keep, allowed)) throw new Error('Use increasing original IDs from ' + allowed.join(','))
    if (note !== undefined && (typeof note !== 'string' || note.length > 1200)) throw new Error('Use a note under 1200 characters')
    this.pending ??= this.view
    this.view = {
      keep: keep === undefined ? [...this.view.keep] : [...keep],
      note: note ?? this.view.note,
    }
    const count = this.view.keep.filter(id => allowed.includes(id)).length
    this.emit({ type: 'context', action: save ? 'memory' : 'edit',
      detail: save ? '保留 ' + count + ' 轮历史与本轮需求' : '选入 ' + count + ' / ' + allowed.length + ' 个上下文块' })
  }

  accept() { this.pending = undefined }

  rollback() {
    if (!this.pending) return false
    this.view = this.pending
    this.accept()
    this.emit({ type: 'context', action: 'rollback', detail: '上下文修改未被接受，已恢复原视图' })
    return true
  }

  manage({ action, keep, note, query, id }: Record<string, unknown>) {
    if (action === 'edit' || action === 'reset_edit') {
      if (action === 'reset_edit') this.select(this.ids(), '')
      else this.select(keep, note)
      return 'Selected blocks ' + JSON.stringify(this.view.keep) + '; original archive intact.'
    }
    const all = [...this.turns.map(t => ({ id: t.id, text: JSON.stringify(t) })),
      ...Array.from(this.batches, ([id, batch]) => ({ id, text: JSON.stringify(batch) }))]
    if (action === 'read') {
      const block = all.find(b => b.id === id)
      if (!block) throw new Error('Unknown block')
      this.emit({ type: 'context', action, detail: '读取历史块 #' + block.id })
      return block.text.slice(0, 8000)
    }
    if (action !== 'search' && action !== 'list') throw new Error('Unknown context operation')
    const term = action === 'search' && typeof query === 'string' ? query.toLowerCase().slice(0, 100) : ''
    const matches = all.flatMap(b => {
      const i = b.text.toLowerCase().indexOf(term)
      if (i < 0) return []
      return [{ id: b.id, active: this.view.keep.includes(b.id), excerpt: b.text.slice(Math.max(0, i - 40), i + 120) }]
    })
    this.emit({ type: 'context', action, detail: '检索到 ' + matches.length + ' 个历史块' })
    return JSON.stringify(matches)
  }

  checkpoint(request: string, reply: string): State {
    const id = (this.turns.at(-1)?.id ?? 0) + 1
    const turns = [...this.turns.map(turn => ({ ...turn })), { id, request, reply: reply.slice(0, 800) }]
    // Only the persistent view is serialized. Tool batches stay request-local.
    while (turns.length > MAX_TURNS || JSON.stringify(turns).length > MAX_ARCHIVE) turns.shift()
    const keep = turns.map(t => t.id).filter(k => k === id || this.view.keep.includes(k))
    return { turns, keep, note: this.view.note }
  }
}
