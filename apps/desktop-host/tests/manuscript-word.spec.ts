/** Word tracked changes: an editor's are read, and Muse's are written for the editor to accept or reject. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { readManuscriptFile } from '../src/manuscript-document.ts'
import { markWordChanges, readWordBody } from '../src/manuscript-word.ts'

const document = (body: string) => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`
const run = (text: string, format = '') => `<w:r>${format}<w:t xml:space="preserve">${text}</w:t></w:r>`
const paragraph = (...content: string[]) => `<w:p>${content.join('')}</w:p>`
const docx = (body: string) => zipSync({ 'word/document.xml': strToU8(document(body)), 'word/styles.xml': strToU8('<styles/>') })
const part = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)['word/document.xml'] ?? new Uint8Array())

const by = 'w:author="王编" w:date="2026-12-09T10:00:00Z"'
const returned = paragraph(run('第1集'))
  + paragraph(run('阿青：我出'), `<w:del w:id="1" ${by}><w:r><w:delText>双倍</w:delText></w:r></w:del>`,
    `<w:ins w:id="2" ${by}>${run('三倍')}</w:ins>`, run('的价钱。'))
  + `<w:p><w:pPr><w:rPr><w:del w:id="3" ${by}/></w:rPr></w:pPr><w:del w:id="4" ${by}><w:r><w:delText>▲她转身就走。</w:delText></w:r></w:del></w:p>`
  + `<w:p><w:pPr><w:rPr><w:ins w:id="5" ${by}/></w:rPr></w:pPr><w:ins w:id="6" ${by}>${run('▲她把剪子拍在柜上。')}</w:ins></w:p>`
  + paragraph(run('掌柜：成交。'))

it('reads a returned draft both ways and says who changed what', () => {
  const read = readWordBody(document(returned))
  expect(read.text).toBe('第1集\n阿青：我出三倍的价钱。\n▲她把剪子拍在柜上。\n掌柜：成交。')
  expect(read.original).toBe('第1集\n阿青：我出双倍的价钱。\n▲她转身就走。\n掌柜：成交。')
  expect(read.revisions.map(({ kind, author, text }) => [kind, author, text])).toEqual([
    ['delete', '王编', '双倍'], ['insert', '王编', '三倍'], ['delete', '王编', '▲她转身就走。'], ['insert', '王编', '▲她把剪子拍在柜上。']])
  expect(read.revisions[0]?.date).toBe('2026-12-09T10:00:00Z')
})

it('opens a draft with tracked changes as its accepted text instead of refusing it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-word-'))
  try {
    await writeFile(join(root, 'returned.docx'), docx(returned))
    const file = await readManuscriptFile('returned.docx', root, { maxFileBytes: 1_000_000, maxTextChars: 100_000 },
      new AbortController().signal)
    expect(file.document.text).toContain('阿青：我出三倍的价钱。')
    expect(file.word?.revisions).toHaveLength(4)
  } finally { await rm(root, { recursive: true, force: true }) }
})

const earlier = ['第1集', '阿青：我出双倍的价钱。', '▲她转身就走。', '掌柜：成交。']
const red = '<w:rPr><w:color w:val="C00000"/></w:rPr>'
const rewritten = docx(paragraph(run('第1集')) + paragraph(run('阿青：', red), run('我出三倍的价钱。'))
  + paragraph(run('掌柜：成交。')) + paragraph(run('▲两人击掌。')))

it('marks changes so accepting them gives the new draft and rejecting them gives the earlier one', () => {
  const marked = markWordChanges(rewritten, earlier, 'Muse', '2026-12-09T12:00:00Z')
  const read = readWordBody(part(marked.bytes))
  expect(read.text).toBe('第1集\n阿青：我出三倍的价钱。\n掌柜：成交。\n▲两人击掌。')
  expect(read.original).toBe(earlier.join('\n'))
  expect(marked.changed).toBe(3)
  // Only the rewritten word is marked inside a line that mostly stayed.
  expect(read.revisions.map(({ kind, author, text }) => [kind, author, text])).toEqual([
    ['delete', 'Muse', '双'], ['insert', 'Muse', '三'], ['delete', 'Muse', '▲她转身就走。'], ['insert', 'Muse', '▲两人击掌。']])
  expect(part(marked.bytes)).toContain('<w:color w:val="C00000"/>')
  expect(unzipSync(marked.bytes)['word/styles.xml']).toBeDefined()
})

it('puts a tracked paragraph mark ahead of its other properties, where Word expects it', () => {
  const styled = docx('<w:p><w:pPr><w:rPr><w:b/></w:rPr></w:pPr>' + run('新的一行。') + '</w:p>')
  expect(part(markWordChanges(styled, [], 'Muse', '2026-12-09T12:00:00Z').bytes)).toMatch(/<w:rPr><w:ins [^>]*\/><w:b\/><\/w:rPr>/u)
})

it('reads a long draft full of escaped characters', () => {
  const lines = Array.from({ length: 3000 }, () => paragraph(run('甲：&quot;走&quot; &amp; &lt;停&gt;')))
  expect(readWordBody(document(lines.join(''))).text.split('\n')[2999]).toBe('甲："走" & <停>')
})

it('reads characters written as numbers, and writes them back readable', () => {
  const numbered = docx(paragraph(run('甲：&#x4E2D;&#25991; &amp;#38; &apos;')))
  expect(readWordBody(part(numbered)).text).toBe("甲：中文 &#38; '")
  const marked = markWordChanges(numbered, [], 'Muse "审校" & <组>', '2026-12-09T12:00:00Z')
  expect(readWordBody(part(marked.bytes))).toMatchObject({ text: "甲：中文 &#38; '", revisions: [{ author: 'Muse "审校" & <组>' }] })
})

it('keeps deletions at the start and end, and rewrites a line split across runs', () => {
  const before = ['开场白。', '甲：我们明天早上就出发。', '结束语。']
  const after = docx(paragraph(run('甲：我们', red), run('今晚就'), run('出发。')))
  const read = readWordBody(part(markWordChanges(after, before, 'Muse', '2026-12-09T12:00:00Z').bytes))
  expect(read.text).toBe('甲：我们今晚就出发。')
  expect(read.original).toBe(before.join('\n'))
})

it('marks nothing when the text did not change, and refuses a document that already has tracked changes', () => {
  const same = markWordChanges(rewritten, ['第1集', '阿青：我出三倍的价钱。', '掌柜：成交。', '▲两人击掌。'], 'Muse', '2026-12-09T12:00:00Z')
  expect(same.changed).toBe(0)
  expect(readWordBody(part(same.bytes)).revisions).toEqual([])
  expect(() => markWordChanges(docx(returned), earlier, 'Muse', '2026-12-09T12:00:00Z')).toThrow('MANUSCRIPT_TRACKED_CHANGES')
})
