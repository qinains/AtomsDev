import assert from 'node:assert/strict'
import { test } from 'node:test'
import { zipSync } from 'fflate'
import { documentExtensions, pdfPageText, readDocument } from './documents.js'

test('document extensions cover office, data and code; markup remains plain text', async () => {
  for (const ext of ['docx', 'pptx', 'xlsx', 'pdf', 'txt', 'md', 'html', 'xml', 'csv', 'tsv', 'json', 'py', 'tsx']) {
    assert.ok(documentExtensions.includes(ext))
  }
  const text = '<article>案例</article>\n<script>demo()</script>'
  assert.deepEqual(await readDocument(new File([text], 'Idea.demo.HTML')), {
    name: 'Idea.demo.HTML', kind: 'text', text,
  })
})

test('UTF-16 Excel exports with BOM and UTF-8 markdown are decoded before truncation', async () => {
  const table = '标题\t趋势\n应用\t+5%'
  const tsv = new File([Buffer.from('\ufeff' + table, 'utf16le')], 'data.tsv')
  assert.deepEqual(await readDocument(tsv), { kind: 'text', name: 'data.tsv', text: table })
  const full = '中'.repeat(12_000)
  assert.deepEqual(await readDocument(new File([full], 'full.md')), { kind: 'text', name: 'full.md', text: full })
  const prefix = 'a'.repeat(11_999)
  assert.deepEqual(await readDocument(new File([prefix + '🌄更多'], 'clip.md')), {
    kind: 'text', name: 'clip.md', text: prefix, truncated: true,
  })
})

test('legacy Chinese exports and a partial UTF-8 character at the read boundary stay readable', async () => {
  for (const payload of [Buffer.from('\ufeff中文', 'utf16le').swap16(), Buffer.from('d6d0cec4', 'hex')]) {
    assert.deepEqual(await readDocument(new File([payload], 'notes.csv')), {
      kind: 'text', name: 'notes.csv', text: '中文',
    })
  }
  const large = new File(['简'.repeat(22_000)], 'large.txt')
  assert.deepEqual(await readDocument(large), {
    kind: 'text', name: 'large.txt', text: '简'.repeat(12_000), truncated: true,
  })
  await assert.rejects(readDocument(new File([Uint8Array.of(255)], 'broken.txt')), /损坏/)
})

test('unsupported, empty, binary and oversized inputs fail with actionable messages', async () => {
  await assert.rejects(readDocument(new File(['abc'], 'data.doc')), /不支持/)
  await assert.rejects(readDocument(new File(['  \n'], 'blank.txt')), /文本/)
  await assert.rejects(readDocument(new File(['abc\0binary'], 'image.md')), /文本/)
  await assert.rejects(readDocument(new File([new Uint8Array(10 * 1024 ** 2 + 1)], 'big.pdf')), /10\s*M/)
})

test('invalid archives and excessive XML inflation fail before DOM parsing', async () => {
  await assert.rejects(readDocument(new File(['not zip'], 'bad.pptx')), /解析/)
  const zip = zipSync({ 'word/document.xml': new Uint8Array(8 * 1024 ** 2) })
  await assert.rejects(readDocument(new File([new Uint8Array(zip)], 'big.docx')), /解压|过大/)
  const dtd = zipSync({ 'word/document.xml': new TextEncoder().encode('<!DOCTYPE doc><doc/>') })
  await assert.rejects(readDocument(new File([new Uint8Array(dtd)], 'bad.docx')), /解析/)
})

test('only relevant office parts count against the expanded budget, all members count against the file limit', async () => {
  const file = (zip: Uint8Array) => new File([new Uint8Array(zip)], 'deck.pptx')
  const page = new Uint8Array(4 * 1024 ** 2 + 1)
  await assert.rejects(readDocument(file(zipSync({
    'ppt/slides/slide1.xml': page, 'ppt/slides/slide2.xml': page, 'ppt/slides/slide3.xml': page,
  }))), /解压后过大/)
  const empty = new Uint8Array()
  const ignored = Object.fromEntries(Array.from({ length: 4096 }, (_, i) => ['media/' + i, empty]))
  await assert.rejects(readDocument(file(zipSync(ignored, { level: 0 }))), /缺少正文/)
  await assert.rejects(readDocument(file(zipSync({ ...ignored, extra: empty }, { level: 0 }))), /数量过多/)
})

test('PDF text ignores structural tags, preserves line breaks and stops at the first over-budget item', () => {
  const items = [
    { type: 'beginMarkedContent' }, { str: 'A', hasEOL: false }, { str: 'B', hasEOL: true },
    { type: 'endMarkedContent' }, { str: 'C', hasEOL: false }, { str: 'D', hasEOL: false },
  ]
  assert.equal(pdfPageText(items, 5), 'AB\nCD')
  assert.equal(pdfPageText(items, 3), 'AB\nC')
})
