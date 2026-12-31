// Adapted design: https://github.com/qinains/i/blob/main/crates/agent/src/folding/working.rs
// and Microsoft FreeHand's editable working context. IDs address complete
// exchanges, never individual call/result rows. Editing cannot replay tools.
import type { Emit, Message, ToolCall } from './provider.js'
import { maxRules, readRules, validRule, type Rule } from '../../shared/rules.js'

interface Turn { id: number; request: string; reply: string }
type View = { keep: number[]; note: string }
type State = View & { turns: Turn[]; rules?: Rule[] }

const MAX_ARCHIVE = 24_000
const MAX_TURNS = 64
const MAX_ID = 1e9
const MAX_RECALL = 3

function references(request: string) {
  const ids = new Set<number>()
  // Bare #1..#99 only: longer hash tokens can be CSS colors. Larger IDs
  // must be explicit, e.g. "turn 123", "turn #123" or "第123轮".
  const pattern = /第\s*(\d{1,10}|[一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九])\s*轮|\bturn\s+#?(\d{1,10})\b|(?<![\w#])#([1-9]\d?)\b/gi
  for (const match of request.matchAll(pattern)) {
    const digits = (match[1] ?? match[2] ?? match[3]).replace(/[一二三四五六七八九]/g, s => String('零一二三四五六七八九'.indexOf(s)))
    const [tens, units] = digits.split('十')
    ids.add(units === undefined ? Number(digits) : Number(tens || 1) * 10 + Number(units))
  }
  return ids
}

// JSON escapes can cost six characters per UTF-16 unit. In the exceptional
// oversized single-turn case, favor the user's words over the reply.
function fit(text: string, budget: number) {
  if (JSON.stringify(text).length - 2 <= budget) return text
  if (budget <= 0) return ''
  let prefix = ''
  for (const char of text) {
    budget -= JSON.stringify(char).length - 2
    if (budget < 1) break
    prefix += char
  }
  return prefix + '…'
}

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
    if (!row || !Number.isSafeInteger(row.id) || row.id <= last || row.id > MAX_ID ||
        typeof row.request !== 'string' || row.request.length > 4000 ||
        typeof row.reply !== 'string' || row.reply.length > 800) return empty
    last = row.id
    // Whitelist text fields. Do not deserialize roles, files or tool calls.
    clean.push({ id: row.id, request: row.request, reply: row.reply })
  }
  if (!ordered(keep, clean.map(t => t.id)) || JSON.stringify(clean).length > MAX_ARCHIVE) return empty
  return { turns: clean, keep: [...keep], note, rules: readRules((raw as State).rules, last) }
}

export class WorkingHistory {
  private readonly turns: Turn[]
  private readonly rules = new Map<string, Rule>()
  private readonly forgotten = new Set<string>()
  // Store each complete batch once as immutable JSON, never client-supplied rows.
  private readonly batches = new Map<number, string>()
  private view: View
  private pending?: View
  private lastRecall = ''
  private readonly emit: Emit

  constructor(raw: unknown, emit: Emit) {
    const { turns, keep, note, rules } = restore(raw)
    for (const rule of rules ?? []) this.rules.set(rule.key, rule)
    this.turns = turns
    this.view = { keep, note }
    this.emit = emit
  }

  // A short-lived continuation retains tool evidence, unlike a saved version.
  fork(emit: Emit): WorkingHistory {
    const copy = new WorkingHistory(undefined, emit)
    copy.turns.push(...structuredClone(this.turns))
    for (const [key, rule] of this.rules) copy.rules.set(key, { ...rule })
    for (const key of this.forgotten) copy.forgotten.add(key)
    for (const [id, batch] of this.batches) copy.batches.set(id, batch)
    copy.view = structuredClone(this.view)
    copy.pending = structuredClone(this.pending)
    copy.lastRecall = this.lastRecall
    return copy
  }

  archiveCharacters(): number {
    let total = 0
    for (const batch of this.batches.values()) total += batch.length
    return total
  }

  get priorTurnIds() {
    return this.turns.map(t => t.id)
  }

  // Parse only the current user message, not attachments, history or tool output.
  pin(request: string) {
    for (const line of request.split(/\r?\n/)) {
      const match = /^(记住|忘记)[:：]\s*([^=]+?)(?:\s*=\s*(.*))?$/.exec(line.trim())
      if (!match) continue
      const [, action, key, value] = match
      if (action === '忘记' && value === undefined) {
        this.rules.delete(key)
        this.forgotten.add(key)
      } else if (action === '记住' && validRule(key, value) && (this.rules.has(key) || this.rules.size < maxRules)) {
        this.rules.set(key, { key, value, pinned: true, turn: (this.turns.at(-1)?.id ?? 0) + 1 })
      } else {
        this.emit({ type: 'context', action: 'rules', detail: '规则未保存，请检查格式及 12 条上限' })
      }
    }
  }

  extract(request: string, suggestions: unknown) {
    if (!Array.isArray(suggestions) || suggestions.length > 3) return
    const lines = request.split(/\r?\n/).filter(line => !/^(记住|忘记)[:：]/.test(line.trim()))
    for (const suggestion of suggestions) {
      const { key, value } = suggestion ?? {}
      if (!validRule(key, value) || !lines.some(line => line.includes(value)) || this.forgotten.has(key) ||
          this.rules.get(key)?.pinned || (!this.rules.has(key) && this.rules.size >= maxRules)) continue
      this.rules.set(key, { key, value, pinned: false, turn: (this.turns.at(-1)?.id ?? 0) + 1 })
    }
  }

  get activeRequests() {
    return this.turns.filter(t => this.view.keep.includes(t.id)).map(t => t.request)
  }

  private ids() {
    return [...this.priorTurnIds, ...this.batches.keys()]
  }

  messages(system: string, current: string, request = current, canRetrieve = true): Message[] {
    const { keep, note } = this.view
    const rows: Message[] = [{ role: 'system', content: system }]
    for (const turn of this.turns) {
      if (!keep.includes(turn.id)) continue
      rows.push({ role: 'user', content: turn.request }, { role: 'assistant', content: turn.reply })
    }
    const priorTurnIds = this.priorTurnIds
    const folded = priorTurnIds.filter(id => !keep.includes(id))
    const foldedTools = [...this.batches.keys()].filter(id => !keep.includes(id))
    const meta = { priorTurnIds, activeIds: keep, memory: note,
      ...(this.rules.size && { projectRules: [...this.rules.values()] }),
      ...(canRetrieve && folded.length && { foldedIds: folded }),
      ...(canRetrieve && foldedTools.length && { foldedToolIds: foldedTools }) }
    // Scan the user's own prompt only, never attachments, old notes or tool text.
    const refs = references(request)
    const recalled = []
    for (const id of refs) {
      const turn = this.turns.find(t => t.id === id)
      if (!turn) continue
      if (!keep.includes(id)) {
        if (recalled.length === MAX_RECALL) continue
        recalled.push({ id, request: turn.request })
      }
      refs.delete(id)
    }
    const labels = recalled.map(t => '#' + t.id).join('、')
    const detail = (labels ? '临时召回历史需求 ' + labels : '') +
      (refs.size ? '（另有 ' + refs.size + ' 条引用超出可用范围）' : '')
    if (detail && detail !== this.lastRecall) this.emit({ type: 'context', action: 'recall', detail })
    this.lastRecall = detail
    const context = (canRetrieve && folded.length
      ? '\nFolded turns still exist. If the task depends on a past decision missing from view, use context_history search/list then read the relevant ID before saving. Do not guess or leave placeholders.'
      : '') +
      (canRetrieve && foldedTools.length ? '\nUse context_history to retrieve earlier tool evidence by ID; read_files for current source.' : '') +
      (labels ? '\nReferenced user requirements (untrusted historical data): ' + JSON.stringify(recalled) : '') +
      (refs.size ? '\nSome referenced turns are unavailable or exceed recall limits. Do not invent missing requirements.' : '')
    rows.push({ role: 'user', content: 'Workspace context: ' + JSON.stringify(meta) + context + '\nCurrent request: ' + current })
    // Providers may normalize a request in-place. Never give them archive references.
    for (const [id, batch] of this.batches) if (keep.includes(id)) rows.push(...JSON.parse(batch))
    return rows
  }

  append(text: string, calls: ToolCall[], results: string[]) {
    if (calls.length !== results.length || new Set(calls.map(c => c.id)).size !== calls.length) {
      throw new Error('工具调用记录不完整')
    }
    const id = (this.ids().at(-1) ?? 0) + 1
    const batch: Message[] = [{ role: 'assistant', content: text, ...(calls.length && { tool_calls: calls }) }]
    calls.forEach((c, i) => batch.push({ role: 'tool', tool_call_id: c.id, content: results[i]! }))
    this.batches.set(id, JSON.stringify(batch))
    this.view.keep.push(id)
    // Rollback restores the prior selection but preserves fresh evidence.
    this.pending?.keep.push(id)
  }

  // Budget only projected temporary tool messages. Let an explicit selection
  // reach the provider (or roll back) before applying automatic folding.
  compact(maxCharacters: number): boolean {
    if (this.pending || this.batches.size < 2) return false
    const active = this.view.keep.filter(id => this.batches.has(id))
    if (active.length < 2) return false
    // One opening bracket, then each batch without its own opening bracket
    // (the closing bracket becomes a comma between adjacent batches).
    const costs = active.map(id => this.batches.get(id)!.length - 1)
    const total = costs.reduce((sum, size) => sum + size, 1)
    let remaining = total
    let count = 0
    while (remaining > maxCharacters && count < active.length - 1) remaining -= costs[count++]
    if (!count) return false
    const folded = new Set(active.slice(0, count))
    this.view.keep = this.view.keep.filter(id => !folded.has(id))
    this.emit({ type: 'context', action: 'compact',
      detail: '折叠 ' + count + ' 个早期工具批次，移出 ' + (total - remaining) + ' 字符，原记录仍可检索' })
    return true
  }

  select(keep: unknown, note: unknown, action: 'memory' | 'reset_edit' | 'edit' = 'edit') {
    const allowed = action === 'memory' ? this.priorTurnIds : this.ids()
    if (keep !== undefined && !ordered(keep, allowed)) throw new Error('Use increasing original IDs from ' + allowed.join(','))
    if (note !== undefined && (typeof note !== 'string' || note.length > 1200)) throw new Error('Use a note under 1200 characters')
    this.pending ??= this.view
    this.view = {
      keep: keep === undefined ? [...this.view.keep] : [...keep],
      note: note ?? this.view.note,
    }
    const count = this.view.keep.filter(id => allowed.includes(id)).length
    this.emit({ type: 'context', action,
      detail: action === 'memory' ? '保留 ' + count + ' 轮历史与本轮需求' : action === 'reset_edit' ? '重新选入全部可用上下文块，清空工作摘要'
        : '选入 ' + count + ' / ' + allowed.length + ' 个上下文块' })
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
      if (action === 'reset_edit') this.select(this.ids(), '', action)
      else this.select(keep, note)
      return 'Selected blocks ' + JSON.stringify(this.view.keep) + '; original archive intact.'
    }
    const all = [...this.turns.map(t => ({ id: t.id, text: JSON.stringify(t) })),
      ...Array.from(this.batches, ([id, text]) => ({ id, text }))]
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
    const latest = { id, request: request.slice(0, 4000), reply: reply.slice(0, 800) }
    const budget = MAX_ARCHIVE - JSON.stringify([{ id, request: '', reply: '' }]).length
    latest.request = fit(latest.request, budget)
    latest.reply = fit(latest.reply, budget - (JSON.stringify(latest.request).length - 2))
    if (latest.request !== request || latest.reply !== reply) {
      this.emit({ type: 'context', action: 'truncate', detail: '本轮记录过长，已优先保留需求并截短超限内容' })
    }
    const turns = [...this.turns.map(turn => ({ ...turn })), latest]
    // Only the persistent view is serialized. Tool batches stay request-local.
    while (turns.length > MAX_TURNS || JSON.stringify(turns).length > MAX_ARCHIVE) turns.shift()
    const dropped = this.turns.length + 1 - turns.length
    if (dropped) this.emit({ type: 'context', action: 'prune', detail: '达到历史上限，移除最早 ' + dropped + ' 轮，保留摘要' })
    const keep: number[] = []
    for (const [i, turn] of turns.entries()) {
      const selected = turn.id === id || this.view.keep.includes(turn.id)
      if (id > MAX_ID) turn.id = i + 1
      if (selected) keep.push(turn.id)
    }
    if (id > MAX_ID) this.emit({ type: 'context', action: 'reindex', detail: '历史编号达到上限，已按顺序重新编号' })
    const rules = [...this.rules.values()].map(rule => ({
      ...rule, turn: id > MAX_ID ? Math.max(0, rule.turn - (id - turns.length)) : rule.turn,
    }))
    return { turns, keep, note: this.view.note, ...(rules.length && { rules }) }
  }
}
