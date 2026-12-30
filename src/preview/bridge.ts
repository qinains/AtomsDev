// The opaque sandbox has no browser storage. Only the current project's bounded
// string map can cross the boundary; never use a key supplied by the frame.
export const storageLimit = 128 * 1024
export const storageKey = (id: string) => 'atomsdev:preview:v1:' + id

export function validSnapshot(data: string): boolean {
  if (data.length > storageLimit) return false
  try {
    const entries: unknown = JSON.parse(data)
    return Array.isArray(entries) && entries.every(row =>
      Array.isArray(row) && row.length === 2 && row.every(item => typeof item === 'string'))
  } catch {
    return false
  }
}

export function readSnapshot(id: string) {
  try {
    const saved = localStorage.getItem(storageKey(id))
    if (saved && validSnapshot(saved)) return saved
  } catch { /* Storage may be disabled in a private window. */ }
  return '[]'
}

export function receiveFrame(
  event: MessageEvent, frame: Window | null, token: string, projectId: string,
  onError?: (error: string) => void,
) {
  if (!frame || event.source !== frame || event.origin !== 'null') return
  const message = event.data
  if (!message || message.token !== token || typeof message.data !== 'string') return
  if (message.kind === 'error') {
    onError?.(message.data.slice(0, 1000))
  } else if (message.kind === 'save' && validSnapshot(message.data)) {
    try {
      localStorage.setItem(storageKey(projectId), message.data)
    } catch {
      onError?.('浏览器存储不可用，本次预览数据无法保存。')
    }
  }
}

// Keep this independent of the host bundler. Inject only escaped JSON literals,
// never a raw storage value (which can itself contain a closing script tag).
export function bootstrap(token: string, snapshot: string, driver?: string) {
  const args = JSON.stringify([token, snapshot, storageLimit]).replace(/</g, '\\u003c')
  // Only the bundled goal driver uses a private port. No raw runtime errors or
  // generated app storage are broadcast to studio listeners during checks.
  const transport = driver ? `
    const { port1, port2 } = new MessageChannel()
    const post = port1.postMessage.bind(port1)
    parent.postMessage({ token, kind: 'goal' }, '*', [port2])
    ;(${driver})(port1, post)
    const send = (kind, data) => post(kind === 'save' ? {kind, data} : {kind: 'error'})
  ` : "const send = (kind, data) => parent.postMessage({token, kind, data}, '*')"
  return `(([token, saved, limit]) => {
    ${transport}
    const report = value => send('error', String(value).slice(0, 1000))
    window.addEventListener('error', event => report(event.message + ' (line ' + event.lineno + ')'))
    window.addEventListener('unhandledrejection', event => report(event.reason))
    window.addEventListener('submit', event => event.preventDefault())
    window.addEventListener('click', event => {
      const link = event.target.closest?.('a,area')
      if (!link || event.defaultPrevented) return
      event.preventDefault()
      // srcdoc resolves #links against the host URL. Keep them inside the app.
      const href = link.getAttribute('href')
      if (href?.startsWith('#')) {
        document.getElementById(href.slice(1))?.scrollIntoView()
      }
    })

    let data = new Map(JSON.parse(saved))
    function commit(next) {
      const text = JSON.stringify([...next])
      if (text.length > limit) throw new DOMException('Preview storage is full', 'QuotaExceededError')
      data = next
      send('save', text)
    }
    const api = {
      get length() { return data.size },
      getItem: key => data.get(String(key)) ?? null,
      setItem: (key, value) => commit(new Map(data).set(String(key), String(value))),
      clear: () => commit(new Map()),
      removeItem(key) {
        const next = new Map(data)
        if (next.delete(String(key))) commit(next)
      },
      key: index => [...data.keys()][index] ?? null
    }
    const storage = new Proxy(Object.create(null), {
      get: (_, key) => key in api ? api[key] : data.get(key),
      set: (_, key, value) => { api.setItem(key, value); return true },
      deleteProperty: (_, key) => { api.removeItem(key); return true },
      ownKeys: () => [...data.keys()],
      has: (_, key) => key in api || data.has(key),
      getOwnPropertyDescriptor: (_, key) => data.has(key)
        ? {configurable:true, enumerable:true, writable:true, value:data.get(key)} : undefined
    })
    Object.defineProperty(window, 'localStorage', {value: storage})
  })(${args});`
}
