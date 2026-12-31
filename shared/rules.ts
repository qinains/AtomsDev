export type Rule = { key: string; value: string; turn: number; pinned: boolean }
export const maxRules = 12

export function validRule(key: unknown, value: unknown) {
  return typeof key === 'string' && /^[\p{L}\p{N}_-]{1,24}$/u.test(key) &&
    typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 120 &&
    !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value)
}

export function readRules(raw: unknown, latest: number): Rule[] {
  if (!Array.isArray(raw) || raw.length > maxRules) return []
  const clean: Rule[] = []
  for (const item of raw) {
    if (!item || !validRule(item.key, item.value) || typeof item.pinned !== 'boolean' ||
      !Number.isSafeInteger(item.turn) || item.turn < 0 || item.turn > latest ||
      clean.some(rule => rule.key === item.key)) return []
    const { key, value, turn, pinned } = item
    clean.push({ key, value, turn, pinned })
  }
  return clean
}
