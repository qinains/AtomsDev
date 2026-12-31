import type { GoalFinding } from '../shared.js'

export const stages = {
  plan: '计划', goal: '目标拆解', build: '构建', repair: '修复', verify: '目标验收', regression: '历史复验',
}
export const operations = {
  model: '模型请求', read_files: '读取文件', context_history: '工作上下文', preview_patch: '试跑草稿',
  save_project: '提交与校验', propose_goal: '拟定目标', propose_plan: '拟定计划',
  search_files: '搜索文件', inspect_structure: '检查结构', other: '其他工具', browser: '浏览器检查',
}
export const outcomes = { ok: '完成', error: '异常', failed: '未通过', review: '待确认' }

export type Span = {
  type: 'trace'
  stage: keyof typeof stages
  operation: keyof typeof operations
  step: number
  ms: number
  outcome: keyof typeof outcomes
  tokens?: { input: number; output: number }
}

// Never record arguments, generated content, raw errors or arbitrary tool names.
export function startSpan(stage: Span['stage'], operation: string, step: number, emit: (span: Span) => void) {
  const start = performance.now()
  const label = Object.hasOwn(operations, operation) ? operation as Span['operation'] : 'other'
  return (outcome: Span['outcome'], tokens?: Span['tokens']) => emit({
    type: 'trace', stage, operation: label, step, outcome, ms: Math.round(performance.now() - start),
    ...(tokens && { tokens: { input: tokens.input, output: tokens.output } }),
  })
}

export async function traceChecks(stage: 'verify' | 'regression', attempt: number, emit: (span: Span) => void,
  run: () => Promise<GoalFinding[]>) {
  const finish = startSpan(stage, 'browser', attempt, emit)
  try {
    const findings = await run()
    finish(findings.some(f => f.status === 'fail') ? 'failed' :
      findings.some(f => f.status === 'manual') ? 'review' : 'ok')
    return findings
  } catch (error) {
    finish('error')
    throw error
  }
}
