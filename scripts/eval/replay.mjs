import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { checkSize } from '../../server/agent/validate.ts'
import { cases } from './cases.mjs'
import { contextCases } from './context.mjs'
import { longCases } from './long.mjs'
import { mediaCases } from './media.mjs'
import { productCases } from './product.mjs'
import { diagnose } from './diagnose.mjs'

async function replay([report, id, trial = '1', stage = 'initial', extra]) {
  const task = [...cases, ...longCases, ...mediaCases, ...productCases, ...contextCases].find(item => item.id === id)
  if (!task || !/^[a-zA-Z0-9_-]{1,60}$/.test(report ?? '') || !/^[1-5]$/.test(trial) ||
      !['seed', 'initial', 'repaired'].includes(stage) || extra !== undefined) return 'arguments'

  const base = resolve('.local/evals', report, id + '-' + trial + '-' + stage)
  const path = base + '.json'
  let files
  try {
    if (realpathSync(path) !== path) return 'candidate'
    const stat = statSync(path)
    if (!stat.isFile() || stat.size > 1024 ** 2) return 'candidate'
    files = JSON.parse(readFileSync(path, 'utf8'))
    checkSize(files, 'app')
    if (!files['index.html']?.trim()) return 'candidate'
  } catch { return 'candidate' }

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  try {
    // Reproduce the original screenshot step, when present, without overwriting evidence.
    const capture = existsSync(base + '.png') ? () => {} : undefined
    return await diagnose(browser, files, task.verify, { width: task.width, capture }, trace)
  } finally { await browser.close() }
}

const trace = {}
const issue = await replay(process.argv.slice(2)).catch(() => 'harness')
console.log(JSON.stringify({ issue, trace }))
process.exitCode = !issue ? 0 : ['runtime', 'interaction'].includes(issue) ? 1 : 2
