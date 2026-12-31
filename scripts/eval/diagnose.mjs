import { verifyInBrowser } from './runner.mjs'

const contextActions = new Set([
  'list', 'search', 'read', 'edit', 'reset_edit', 'memory', 'rejected', 'rollback',
  'recall', 'prune', 'truncate', 'reindex', 'compact', 'prefill',
])

export async function observeContext(turns, run) {
  const turn = { actions: [] }
  turns.push(turn)
  const result = await run(event => {
    if (event.type === 'context' && contextActions.has(event.action)) turn.actions.push(event.action)
    if (event.type === 'usage') {
      const usage = turn.usage ??= {calls:0,input:0,output:0,cached:0}
      usage.calls++
      for (const key of ['input','output','cached']) {
        if (Number.isSafeInteger(event[key]) && event[key]>=0) usage[key]+=event[key]
      }
    }
    if (event.type === 'tool' && event.name === 'read_files') {
      for (const {path,offset,length} of event.ranges ?? []) {
        if (['index.html','app.js','styles.css','app/index.tsx','src/App.tsx'].includes(path) &&
          [offset,length].every(n=>Number.isSafeInteger(n) && n>=0)) {
          (turn.reads ??= []).push({path,offset,length})
        }
      }
    }
  })
  const state = result.state
  if (state) {
    turn.keptPrior = state.keep.filter(id => id !== state.turns.at(-1)?.id)
    turn.archived = state.turns.length
    turn.noteChars = state.note.length
    if (Array.isArray(state.rules)) turn.ruleCount = state.rules.length
  }
  return result
}

const builtins = new Set([
  'TypeError', 'SyntaxError', 'ReferenceError', 'RangeError', 'URIError', 'EvalError',
  'AggregateError', 'DOMException', 'SecurityError', 'NotAllowedError', 'AbortError',
])

function runtime(error) {
  const kind = builtins.has(error.name) ? error.name : 'Error'
  const match = error.stack?.match(/^\s+at [^\n]*?about:srcdoc:(\d{1,7}):(\d{1,7})\)?$/m)
  return match ? { kind, line: Number(match[1]), column: Number(match[2]) } : { kind }
}

function oracle(error) {
  const kind = error.name === 'AssertionError' ? 'AssertionError'
    : error.name === 'TimeoutError' ? 'TimeoutError'
    : error.message?.includes('strict mode violation') ? 'strict' : 'Error'
  // The outermost oracle frame identifies the specific step, not a shared helper.
  const frames = error.stack?.matchAll(/^\s+at [^\n]*[\\/]scripts[\\/]eval[\\/](cases|product|media|long|context)\.mjs:(\d{1,6}):\d+\)?$/gm)
  const step = frames && [...frames].at(-1)
  return step ? { kind, source: step[1] + '.mjs:' + Number(step[2]) } : { kind }
}

export async function diagnose(browser, files, verify, opts, trace) {
  function record(key, classify, error) {
    try { trace[key] ??= classify(error) } catch { /* Diagnostics must not change the verdict. */ }
  }
  const observed = {
    isConnected: () => browser.isConnected(),
    async newPage(options) {
      const page = await browser.newPage(options)
      page.on('pageerror', error => record('runtime', runtime, error))
      return page
    },
  }
  return verifyInBrowser(observed, files, async (...args) => {
    try { return await verify(...args) }
    catch (error) {
      record('oracle', oracle, error)
      throw error
    }
  }, opts)
}
