import type { Files, GoalCheck, GoalFinding, GoalStep } from '../../shared.js'
import type { Observation } from '../../shared/probe.js'
import { bootstrap, validSnapshot } from './bridge.js'
import driver from './goal-driver.js?raw'
import { renderDocument, renderers, resolveRenderer, type Renderer } from './render.js'

const manual: GoalFinding = { status: 'manual', detail: '需手动验收' }
const failure = (detail: string): GoalFinding => ({ status: 'fail', detail })

function missing(step: GoalStep) {
  const reason = { visible: '未看到', absent: '仍然可见', click: '未找到按钮', fill: '未找到输入框', reload: '刷新失败' }
  return reason[step.action] + '“' + step.target.slice(0, 80) + '”'
}

function verifyOne(files: Files, renderer: Renderer, steps: GoalStep[], signal: AbortSignal,
  observe?: (value: Observation) => void): Promise<GoalFinding> {
  return new Promise((resolve, reject) => {
    let frame: HTMLIFrameElement | undefined
    let port: MessagePort | undefined
    let timer: number
    let token = ''
    let snapshot = '[]'
    let index = 0

    function unmount() {
      clearTimeout(timer)
      port?.close()
      port = undefined
      frame?.remove()
      frame = undefined
    }

    function finish(result?: GoalFinding) {
      unmount()
      window.removeEventListener('message', connect)
      signal.removeEventListener('abort', abort)
      if (result) resolve(result)
      else reject(signal.reason)
    }
    const abort = () => finish()
    const fail = (reason: string, outcome: Observation['outcome'] = 'unavailable') => {
      observe?.({ outcome, completed: index })
      finish(failure('第' + (index + 1) + '步 ' + reason))
    }
    function watchdog(ms: number) {
      clearTimeout(timer)
      timer = window.setTimeout(() => fail('验收超时'), ms)
    }

    function mount() {
      unmount()
      try {
        token = crypto.randomUUID()
        frame = document.createElement('iframe')
        frame.setAttribute('sandbox', 'allow-scripts allow-forms')
        frame.referrerPolicy = 'no-referrer'
        frame.inert = true
        frame.setAttribute('aria-hidden', 'true')
        // Give the app a real viewport so layout and visibility checks still work.
        frame.style.cssText = 'position:fixed;inset:0 auto auto 0;height:800px;opacity:0;pointer-events:none;border:0;z-index:-1'
        frame.style.width = renderer.id === 'expo' ? '390px' : '1100px'
        frame.srcdoc = renderDocument(files, { bridge: bootstrap(token, snapshot, driver) }, [renderer])
        watchdog(3000)
        document.body.append(frame)
      } catch {
        fail('预览加载失败')
      }
    }

    function next() {
      if (index >= steps.length) {
        observe?.({ outcome: 'pass', completed: index })
        finish({ status: 'pass', detail: steps.length + ' 步已通过' })
        return
      }
      const { action, target, value } = steps[index]
      if (action === 'reload') {
        index++
        mount()
      } else {
        watchdog(2300)
        port!.postMessage({ action, target, value })
      }
    }

    function connect(event: MessageEvent) {
      if (port || !frame || event.origin !== 'null' || event.source !== frame.contentWindow ||
          event.data?.kind !== 'goal' || event.data.token !== token || !event.ports[0]) return
      const current = port = event.ports[0]
      current.onmessage = ({ data }) => {
        if (current !== port) return
        switch (data?.kind) {
          case 'ready': next(); break
          case 'ok': index++; next(); break
          case 'save':
            if (typeof data.data === 'string' && validSnapshot(data.data)) snapshot = data.data
            else fail('测试存储异常')
            break
          case 'blank': fail('页面空白', 'blank'); break
          case 'missing': fail(missing(steps[index]), 'missing'); break
          default: fail('应用运行错误', 'runtime')
        }
      }
    }

    signal.throwIfAborted()
    signal.addEventListener('abort', abort, { once: true })
    window.addEventListener('message', connect)
    mount()
  })
}

// A failed module download says nothing about the app. It must not be reported
// as a failed check, which could trigger a paid repair attempt.
function load(plugin: Renderer, signal: AbortSignal) {
  return new Promise<Renderer>((resolve, reject) => {
    function finish(loaded?: Renderer) {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      if (loaded) resolve(loaded)
      else reject(signal.reason ?? new Error('验收模块加载失败，请联网后继续目标。'))
    }
    const stop = () => finish()
    const timer = window.setTimeout(stop, 20000)
    signal.addEventListener('abort', stop, { once: true })
    resolveRenderer(plugin).then(finish, stop)
  })
}

async function prepare(files: Files, signal: AbortSignal) {
  const plugin = renderers.find(item => item.supports(files))
  if (!plugin) return
  const active = await load(plugin, signal)
  signal.throwIfAborted()
  try {
    const source = active.render(files)
    return { ...active, render: () => source }
  } catch {
    return undefined
  }
}

export async function probeDraft(files: Files, check: GoalCheck, signal: AbortSignal): Promise<Observation> {
  const renderer = await prepare(files, signal)
  if (!renderer) return { outcome: 'compile', completed: 0 }
  let observation: Observation = { outcome: 'unavailable', completed: 0 }
  await verifyOne(files, renderer, check.steps, signal, value => { observation = value })
  return observation
}

export async function verifyGoal(files: Files, checks: GoalCheck[], signal: AbortSignal,
  progress?: (completed: GoalFinding[]) => void): Promise<GoalFinding[]> {
  signal.throwIfAborted()
  const renderer = checks.some(check => check.steps.length) ? await prepare(files, signal) : undefined
  const findings: GoalFinding[] = []
  for (const { steps } of checks) {
    signal.throwIfAborted()
    const result = !steps.length ? manual : !renderer ? failure('预览编译失败') : await verifyOne(files, renderer, steps, signal)
    findings.push(result)
    progress?.([...findings])
  }
  return findings
}
