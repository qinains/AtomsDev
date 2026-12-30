import assert from 'node:assert/strict'
import { test } from 'node:test'
import { zipSync } from 'fflate'
import { documentExtensions, readDocument } from './documents.js'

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
