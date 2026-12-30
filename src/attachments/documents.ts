import type { Attachment } from '../../shared.js'
import { maxSourceBytes } from '../../shared/attachments.js'

export const documentExtensions: string[] = [
  'pdf', 'docx', 'pptx', 'xlsx', 'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'xml',
  'html', 'htm', 'css', 'scss', 'less', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'vue', 'svelte',
  'py', 'java', 'kt', 'swift', 'c', 'cpp', 'h', 'go', 'rs', 'cs', 'php', 'rb', 'sql', 'sh',
  'yaml', 'yml', 'toml', 'ini', 'log', 'rst',
]
const limit = 12_000
const MiB = 1024 ** 2
class DocumentError extends Error {}

async function plainText(file: File) {
  const head = new Uint8Array(await file.slice(0, 64 * 1024).arrayBuffer())
  const truncated = head.length < file.size
  const decode = (encoding: string) => new TextDecoder(encoding, { fatal: true }).decode(head, { stream: truncated })
  const encoding = head[0] === 255 && head[1] === 254 ? 'utf-16le'
    : head[0] === 254 && head[1] === 255 ? 'utf-16be' : 'utf-8'
  let text
  try { text = decode(encoding) } catch { text = decode('gb18030') }
  if (text.includes('\0')) throw new DocumentError('文件不是可读取的文本，请另存为 UTF-8。')
  return { text, truncated }
}

type PdfItem = { str: string; hasEOL: boolean } | { type: string }

// Marked-content boundaries have no text. Stop at the first item over budget
// so the caller can distinguish an exact fit from a clipped page.
export function pdfPageText(items: Iterable<PdfItem>, remaining: number) {
  let text = ''
  for (const item of items) {
    if ('str' in item) text += item.str + (item.hasEOL ? '\n' : '')
    if (text.length > remaining) break
  }
  return text
}

async function pdf(file: File) {
  const [lib, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')])
  lib.GlobalWorkerOptions.workerSrc = worker.default
  const task = lib.getDocument({
    data: new Uint8Array(await file.arrayBuffer()), useWorkerFetch: false, useWasm: false, disableFontFace: true,
  })
  try {
    const doc = await task.promise
    let text = ''
    let pageCount = 0
    while (pageCount < Math.min(doc.numPages, 100) && text.length <= limit) {
      const page = await doc.getPage(++pageCount)
      const content = await page.getTextContent()
      text += pdfPageText(content.items, limit - text.length) + '\n'
      page.cleanup()
    }
    if (!text.trim()) throw new DocumentError('PDF 未提取到文本，扫描件请改传截图。')
    return { text, truncated: pageCount < doc.numPages }
  } finally {
    await task.destroy()
  }
}

const parts: Record<string, RegExp> = {
  docx: /^word\/document\.xml$/,
  pptx: /^ppt\/slides\/slide\d+\.xml$/,
  xlsx: /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/,
}

function xml(bytes: Uint8Array) {
  const source = new TextDecoder().decode(bytes)
  if (/<!DOCTYPE/i.test(source)) throw new DocumentError('无法解析含 DTD 的文档。')
  const doc = new DOMParser().parseFromString(source, 'application/xml')
  if (tags(doc, 'parsererror').length) throw new DocumentError('无法解析文档 XML。')
  return doc
}

const tags = (node: Document | Element, tag: string) => node.getElementsByTagNameNS('*', tag)
const runs = (node: Element) => Array.from(tags(node, 't'), run => run.textContent).join('')

function* sheet(doc: Document, strings: string[]) {
  for (const row of tags(doc, 'row')) {
    let previous = 0
    for (const cell of tags(row, 'c')) {
      const letters = cell.getAttribute('r')?.match(/^[A-Z]{1,3}/)?.[0]
      const position = letters ? [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) : previous + 1
      if (previous) yield '\t'
      if (position > previous + 1) yield '\t'.repeat(position - previous - 1)
      previous = position
      const type = cell.getAttribute('t')
      const value = tags(cell, 'v')[0]?.textContent ?? ''
      if (type === 's') yield /^\d+$/.test(value) ? strings[Number(value)] ?? '' : ''
      else yield type === 'inlineStr' ? runs(cell) : value
    }
    yield '\n'
  }
}

async function office(file: File, ext: string) {
  const { unzipSync } = await import('fflate')
  let entries = 0
  let expanded = 0
  let compressed = 0
  // fflate filters central-directory entries before allocating the output
  // buffer. Account for stored entries and overlapping compressed ranges too.
  const files = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter({ name, size, originalSize }) {
      if (++entries > 4096) throw new DocumentError('文档内文件数量过多。')
      if (!parts[ext].test(name)) return false
      const bytes = Math.max(size, originalSize)
      expanded += bytes
      compressed += size
      if (!Number.isSafeInteger(expanded) || bytes > 6 * MiB || expanded > 12 * MiB || compressed > file.size) {
        throw new DocumentError('文档解压后过大，请拆分后重试。')
      }
      return true
    },
  })
  const shared = files['xl/sharedStrings.xml']
  const strings = shared ? Array.from(tags(xml(shared), 'si'), runs) : []
  const pages = Object.keys(files).filter(name => name !== 'xl/sharedStrings.xml')
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  if (!pages.length) throw new DocumentError('无法解析文档，缺少正文。')
  let text = ''
  // Keep the buffer bounded, but don't count trailing separators as lost content.
  function append(fragment: string) {
    const remaining = limit - text.length
    text += fragment.slice(0, remaining)
    return fragment.length > remaining && /\S/.test(fragment.slice(remaining))
  }
  for (const name of pages) {
    const doc = xml(files[name])
    if (ext === 'xlsx') {
      for (const fragment of sheet(doc, strings)) {
        if (append(fragment)) return { text, truncated: true }
      }
    } else {
      for (const paragraph of tags(doc, 'p')) {
        if (append(runs(paragraph) + '\n')) return { text, truncated: true }
      }
    }
  }
  return { text, truncated: false }
}

export async function readDocument(file: File): Promise<Attachment> {
  const name = file.name
  const ext = name.split('.').pop()!.toLowerCase()
  if (file.size > maxSourceBytes) throw new DocumentError('每个文档最大 10 MiB，请拆分后上传。')
  if (!documentExtensions.includes(ext)) throw new DocumentError('不支持该文档格式，请转为 PDF 或纯文本。')
  try {
    const source = await (ext === 'pdf' ? pdf(file) : parts[ext] ? office(file, ext) : plainText(file))
    const text = source.text.trimEnd()
    if (!text) throw new DocumentError('未提取到有效文本，请检查文件内容。')
    const clipped = source.truncated || text.length > limit
    return {
      kind: 'text', name, text: text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, ''),
      ...(clipped && { truncated: true }),
    }
  } catch (error) {
    if (error instanceof DocumentError) throw error
    throw new DocumentError('无法解析该文档，请检查文件是否损坏或加密，或改传纯文本。')
  }
}
