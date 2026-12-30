function stats(runs) {
  const completed = runs.filter(r => r.status === 'pass' || r.status === 'fail')
  const valid = completed.length
  const passed = completed.filter(r => r.status === 'pass')
  const pass = passed.length
  const rate = n => valid ? n / valid : null
  const times = completed.map(r => r.ms).sort((a, b) => a - b)
  // Nearest rank: latency is always an observed duration, not an interpolation.
  const percentile = p => times[Math.ceil(valid * p) - 1] ?? null
  // A failed request can still incur charges. Never report a partial total as exact.
  const tokens = key => runs.length && runs.every(r => Number.isSafeInteger(r[key]) && r[key] >= 0)
    ? runs.reduce((n, r) => n + r[key], 0) : null
  return {
    total: runs.length, valid, pass, fail: valid - pass, error: runs.length - valid,
    passRate: rate(pass), firstPassRate: rate(passed.filter(r => r.repairs === 0).length),
    repairRate: rate(completed.filter(r => r.repairs > 0).length),
    p50Ms: percentile(0.5), p95Ms: percentile(0.95), input: tokens('input'), output: tokens('output'),
  }
}

export function summarize(runs) {
  const groups = Object.groupBy(runs, r => r.id)
  const byCase = Object.fromEntries(Object.entries(groups).map(([id, rows]) => [id, stats(rows)]))
  return { ...stats(runs), byCase }
}

function validate(report, label, issues) {
  const { suite, repeats, runs } = report ?? {}
  if (typeof suite !== 'string' || !suite.trim() || !Number.isSafeInteger(repeats) || repeats < 1 ||
      !Array.isArray(runs) || !runs.length) {
    issues.push(label + '：报告不完整')
    return
  }
  const cases = new Map()
  for (const row of runs) {
    const { id, trial, status } = row ?? {}
    if (typeof id !== 'string' || !id.trim() || !Number.isSafeInteger(trial) || trial < 1 || trial > repeats) {
      issues.push(label + '：无效的题目或轮次')
      return
    }
    if (!cases.has(id)) cases.set(id, new Set())
    const seen = cases.get(id)
    if (seen.has(trial)) issues.push(label + '：重复记录 ' + id + '#' + trial)
    seen.add(trial)
    if (status !== 'pass' && status !== 'fail') issues.push(label + '：无有效结果 ' + id + '#' + trial)
  }
  for (const [id, seen] of cases) if (seen.size !== repeats) issues.push(label + '：缺少轮次 ' + id)
  if (report.ids && (!Array.isArray(report.ids) || report.ids.length !== cases.size ||
      [...cases.keys()].some(id=>!report.ids.includes(id)))) issues.push(label+'：评测尚未完成')
  return [...cases.keys()].sort()
}

export function compare(baselineReport, currentReport) {
  const issues = [], regressions = [], improvements = [], warnings = []
  const before = validate(baselineReport, '基线', issues)
  const after = validate(currentReport, '当前', issues)
  if (before && after) {
    if (baselineReport.suite !== currentReport.suite) issues.push('评测集不同')
    if (baselineReport.repeats !== currentReport.repeats) issues.push('重复次数不同')
    if (before.length !== after.length || before.some((id, i) => after[i] !== id)) issues.push('题目不匹配')
  }
  const result = { comparable: !issues.length, regressed: false, issues, regressions, improvements, warnings }
  if (issues.length) return result
  const baseline = summarize(baselineReport.runs)
  const current = summarize(currentReport.runs)
  for (const key of ['tools','revision','browser','protocol']) {
    if (JSON.stringify(baselineReport[key]) !== JSON.stringify(currentReport[key])) {
      warnings.push(key+' 已变化，差异不一定来自模型')
    }
  }
  for (const id of before) {
    const a = baseline.byCase[id], b = current.byCase[id]
    if (b.pass < a.pass) regressions.push(id)
    if (b.pass > a.pass) improvements.push(id)
    if (b.firstPassRate < a.firstPassRate) warnings.push(id + '：首轮通过率下降')
    if (b.repairRate > a.repairRate) warnings.push(id + '：修复率上升')
  }
  for (const key of ['p50Ms', 'p95Ms', 'input', 'output']) {
    const a = baseline[key], b = current[key]
    if (a !== null && b !== null && a !== b) warnings.push(key + ': ' + a + ' → ' + b)
  }
  result.regressed = regressions.length > 0
  return result
}
