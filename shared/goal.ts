import type { GoalCheck, GoalFinding, GoalStep } from '../shared.js'

export const goalLimits = { checks: 5, steps: 6, title: 80, target: 80, value: 160 } as const
export const goalActions = ['click', 'fill', 'visible', 'absent', 'reload'] as const

function fields(input: unknown, keys: string[]): input is Record<string, unknown> {
  return !!input && typeof input === 'object' && !Array.isArray(input) &&
    Object.keys(input).length === keys.length && keys.every(key => Object.hasOwn(input, key))
}

function label(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max &&
    value.trim() === value && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value)
}

// Targets are literal labels, never selector programs. Disallow common
// selector spellings so a plan can't silently depend on the generated DOM.
const selector = /^(?:[.#][a-z_-]|\[.+\]|\/\/|[a-z]+[.#\[]|[a-z]+\s*>\s*[a-z]|:(?:is|nth|has|not)\()/i

function validStep(step: unknown): step is GoalStep {
  if (!fields(step, ['action', 'target']) && !fields(step, ['action', 'target', 'value'])) return false
  if (!goalActions.some(action => action === step.action)) return false
  if (step.action === 'fill' ? !label(step.value, goalLimits.value) : Object.hasOwn(step, 'value')) return false
  if (step.action === 'reload' && step.target === '') return true
  return label(step.target, goalLimits.target) && !selector.test(step.target)
}

export function validChecks(input: unknown): input is GoalCheck[] {
  if (!Array.isArray(input) || !input.length || input.length > goalLimits.checks) return false
  let automatic = false
  for (const check of input) {
    if (!fields(check, ['title', 'steps']) || !label(check.title, goalLimits.title)) return false
    const steps = check.steps
    if (!Array.isArray(steps) || steps.length > goalLimits.steps) return false
    if (!steps.length) continue
    const last = steps.at(-1)
    let seen = false
    let changed = false
    for (const [i, step] of steps.entries()) {
      if (!validStep(step)) return false
      if (step.action === 'absent') {
        if (i !== steps.length - 1 || !changed) return false
      } else if (step.action === 'visible') {
        if (step.target === last?.target) {
          seen = true
          changed = false
        }
      } else if (seen) changed = true
    }
    if (last.action !== 'visible' && last.action !== 'absent') return false
    automatic = true
  }
  return automatic
}

export function validFindings(checks: GoalCheck[], input: unknown): input is GoalFinding[] {
  if (!Array.isArray(input) || input.length !== checks.length) return false
  return checks.every(({ steps }, index) => {
    const item = input[index]
    return fields(item, ['status', 'detail']) && typeof item.detail === 'string' &&
      !!item.detail.trim() && item.detail.length <= 500 &&
      (steps.length ? item.status === 'pass' || item.status === 'fail' : item.status === 'manual')
  })
}
