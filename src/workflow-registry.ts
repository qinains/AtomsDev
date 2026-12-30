import { parsePlugin, type WorkflowPlugin } from '../shared/workflow-plugin'

type Installed = { plugin: WorkflowPlugin; enabled: boolean }
const registry = 'atomsdev.workflow-plugins.v1'
const capacity = 24
const byteLimit = 32 * 1024

function read(): Installed[] {
  let raw
  try { raw = localStorage.getItem(registry) }
  catch { throw Error('无法读取浏览器存储，请检查隐私设置。') }
  if (!raw || raw.length > 512 * 1024) return []
  let rows: unknown
  try { rows = JSON.parse(raw) } catch { return [] }
  if (!Array.isArray(rows)) return []
  const entries = new Map<string, Installed>()
  for (const row of rows) {
    if (typeof row?.enabled !== 'boolean') continue
    try {
      const plugin = parsePlugin(row.plugin)
      if (!entries.has(plugin.command)) entries.set(plugin.command, { plugin, enabled: row.enabled })
      if (entries.size === capacity) break
    } catch { /* Skip just the damaged entry. */ }
  }
  return [...entries.values()]
}

function write(items: Installed[]) {
  try { localStorage.setItem(registry, JSON.stringify(items)) }
  catch { throw Error('无法保存插件，请检查浏览器存储空间和隐私设置。') }
}

export function listPlugins(): Installed[] {
  // Reads by the UI are best-effort; mutations must never overwrite an unreadable registry.
  try { return read() } catch { return [] }
}

export function savePlugin(plugin: WorkflowPlugin) {
  const valid = parsePlugin(plugin)
  const items = read()
  const previous = items.find(item => item.plugin.command === valid.command)
  if (previous) previous.plugin = valid
  else {
    if (items.length >= capacity) throw Error('最多安装 24 个插件，请先移除不需要的插件。')
    items.push({ plugin: valid, enabled: true })
  }
  write(items)
}

export function removePlugin(command: string) {
  write(read().filter(item => item.plugin.command !== command))
}

export function setPluginEnabled(command: string, enabled: boolean) {
  const items = read()
  const entry = items.find(item => item.plugin.command === command)
  if (!entry) throw Error('找不到该插件，请刷新后重试。')
  entry.enabled = enabled
  write(items)
}

function pluginURL(input: string) {
  const url = input.trim()
  const path = url.startsWith(location.origin + '/') ? url.slice(location.origin.length) : url
  if (/^\/plugins\/[a-z][a-z0-9-]{1,23}\.json$/.test(path)) return location.origin + path
  if (/^https:\/\/raw\.githubusercontent\.com\/[\w-]+\/(?:[\w.-]+\/){2,}[\w.-]+\.json$/.test(url) &&
      !/\/\.{1,2}\//.test(url)) return url
  throw Error('仅支持本站 /plugins/ 插件或 raw.githubusercontent.com 的 HTTPS JSON 链接。')
}

class DownloadError extends Error {}

async function download(url: string, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted()
  const response = await fetch(url, {
    signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
  })
  const reader = response.body?.getReader()
  if (!reader) throw new DownloadError('插件下载失败，响应为空。')
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    if (!response.ok || response.redirected) throw new DownloadError('插件下载失败，请检查链接。')
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (type !== 'application/json' && type !== 'text/plain') throw new DownloadError('插件必须是 JSON 文本文件。')
    const tooLarge = new DownloadError('插件文件不能超过 32 KiB。')
    if (Number(response.headers.get('content-length')) > byteLimit) throw tooLarge
    const bytes = new Uint8Array(byteLimit)
    let size = 0
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      if (size + value.length > byteLimit) throw tooLarge
      bytes.set(value, size)
      size += value.length
    }
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))) }
    catch { throw new DownloadError('插件不是有效的 UTF-8 JSON 文件。') }
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
  }
}

export async function fetchPlugin(url: string, signal: AbortSignal): Promise<WorkflowPlugin> {
  const source = pluginURL(url)
  const timeout = AbortSignal.timeout(10_000)
  let raw
  try { raw = await download(source, AbortSignal.any([signal, timeout])) }
  catch (error) {
    signal.throwIfAborted()
    if (timeout.aborted) throw Error('插件下载超时，请稍后重试。')
    if (error instanceof DownloadError) throw error
    throw Error('插件下载失败，请检查网络和链接。')
  }
  signal.throwIfAborted()
  return parsePlugin(raw)
}
