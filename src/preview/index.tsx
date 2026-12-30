import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Files } from '../../shared.js'
import { bootstrap, readSnapshot, receiveFrame, storageKey } from './bridge.js'
import { renderDocument, renderers, resolveRenderer, type Renderer } from './render.js'

export { renderers, type Renderer } from './render.js'

export function removeProjectStorage(projectId: string): void {
  try { localStorage.removeItem(storageKey(projectId)) } catch { /* Storage is disabled. */ }
}

interface PreviewProps {
  files: Files
  projectId: string
  thumbnail?: boolean
  onError?: (error: string) => void
  title?: string
  className?: string
}

export function Preview(props: PreviewProps) {
  const plugin = renderers.find(item => item.supports(props.files))
  if (plugin?.load && !props.thumbnail) return <DeferredPreview key={plugin.id} {...props} plugin={plugin}/>
  return <Frame {...props} plugin={plugin}/>
}

function DeferredPreview({ plugin, ...props }: PreviewProps & { plugin: Renderer }) {
  const [ready, setReady] = useState<Renderer | null>()
  useEffect(() => {
    let active = true
    resolveRenderer(plugin).then(
      renderer => { if (active) setReady(renderer) },
      () => { if (active) setReady(null) },
    )
    return () => { active = false }
  }, [plugin])
  if (ready === null) return <div role="alert">预览模块加载失败，请刷新预览。</div>
  if (!ready) return <div role="status">正在加载预览…</div>
  return <Frame {...props} plugin={ready}/>
}

function Frame({ files, projectId, thumbnail, onError, title, className, plugin }: PreviewProps & { plugin?: Renderer }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const report = useRef(onError)
  useLayoutEffect(() => { report.current = onError }, [onError])

  // Re-renders of a chat stream must not restart the currently running app.
  const source = useMemo(() => JSON.stringify(files), [files])
  const session = useMemo(() => {
    try {
      const token = crypto.getRandomValues(new Uint32Array(4)).join('-')
      const mode = thumbnail ? 'thumbnail' : {
        bridge: bootstrap(token, typeof window === 'undefined' ? '[]' : readSnapshot(projectId)),
      }
      return { token, doc: renderDocument(JSON.parse(source), mode, plugin && [plugin]) }
    } catch (error) {
      return { error: error instanceof Error ? error.message : '无法加载预览。' }
    }
  }, [source, projectId, thumbnail, plugin])

  useLayoutEffect(() => {
    if (thumbnail) return
    if (session.token === undefined) {
      report.current?.(session.error)
      return
    }
    const token = session.token
    const handle = (event: MessageEvent) =>
      receiveFrame(event, frame.current?.contentWindow ?? null, token, projectId, report.current)
    window.addEventListener('message', handle)
    return () => window.removeEventListener('message', handle)
  }, [session, projectId, thumbnail])

  if (!session.token) return <div role="alert" className={className}>{session.error}</div>
  return (
    <div className={className} style={{ width:'100%', height:'100%', overflow:'hidden', background:'#fff' }}>
      <iframe
        key={session.token}
        ref={frame}
        title={title ?? '应用预览'}
        // Chromium needs allow-forms even for local submit handlers. The document
        // CSP disallows all form destinations, including direct form.submit().
        sandbox={thumbnail ? '' : 'allow-scripts allow-forms'}
        referrerPolicy="no-referrer"
        srcDoc={session.doc}
        inert={thumbnail}
        aria-hidden={thumbnail}
        tabIndex={thumbnail ? -1 : undefined}
        loading={thumbnail ? 'lazy' : 'eager'}
        style={thumbnail
          ? { border:0, width:'400%', height:'400%', transform:'scale(.25)', transformOrigin:'0 0', pointerEvents:'none' }
          : { border:0, width:'100%', height:'100%', display:'block' }}
      />
    </div>
  )
}

export async function projectArchive(files: Files) {
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  const plugin = renderers.find(item => item.supports(files))
  const html = renderDocument(files, 'export', plugin && [await resolveRenderer(plugin)])
  if (plugin?.template) {
    const { entry, offline, files: loadFiles } = plugin.template
    for (const [name, content] of Object.entries(await loadFiles())) zip.file(name, content)
    zip.file(entry, files[entry])
    zip.file(offline, html)
  } else {
    zip.file('index.html', html)
    for (const name of ['index.html', 'app.js', 'styles.css']) {
      if (typeof files[name] === 'string') zip.file('source/' + name, files[name]!)
    }
  }
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' })
}

export async function downloadProject(files: Files, name: string) {
  const blob = await projectArchive(files)
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = (name.replace(/[^\p{L}\p{N}\s._-]/gu, '').trim().slice(0, 80) || 'AtomsDev') + '.zip'
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(link.href), 30_000)
}
