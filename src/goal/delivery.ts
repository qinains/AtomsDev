import { validChecks, validFindings } from '../../shared/goal'
import type { Version } from '../contract'

// Derive the verdict from this version, including confirmations made after saving.
// Neither the model's reply nor a successful draft probe is delivery evidence.
export function delivery({ goal, regression }: Pick<Version, 'goal' | 'regression'>) {
  const history = regression?.items.map(item => item.check)
  const current = goal && validChecks(goal.checks) && validFindings(goal.checks, goal.findings)
    ? goal.findings : undefined
  const prior = regression && history && validChecks(history) && history.every(c => c.steps.length) && validFindings(history, regression.findings)
    ? regression.findings : undefined
  if (prior?.some(f => f.status === 'fail')) return 'regressed'
  if (current?.some(f => f.status === 'fail')) return 'failed'
  if ((goal && !current) || (regression && !prior)) return 'interrupted'
  if (current?.some((f, i) => f.status === 'manual' && !goal!.confirmed?.includes(i))) return 'review'
  if (current) return 'verified'
  return prior ? 'historyOnly' : 'unchecked'
}

export const deliveryLabels = {
  regressed: '历史功能未通过',
  failed: '目标验收未通过',
  interrupted: '验收结果不完整',
  review: '有待人工确认的验收项',
  verified: '本版验收项已通过',
  historyOnly: '仅复验了历史功能，本次改动未单独验收',
  unchecked: '本版未执行功能验收',
}

export function needsAcknowledgement(status: ReturnType<typeof delivery>) {
  return ['regressed', 'failed', 'interrupted', 'review'].includes(status)
}
