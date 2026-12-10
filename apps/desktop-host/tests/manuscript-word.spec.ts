/** Word tracked changes an editor made are read, with who made them. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { readManuscriptFile } from '../src/manuscript-document.ts'
import { readWordBody } from '../src/manuscript-word.ts'

const document = (body: string) => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`
const run = (text: string, format = '') => `<w:r>${format}<w:t xml:space="preserve">${text}</w:t></w:r>`
const paragraph = (...content: string[]) => `<w:p>${content.join('')}</w:p>`
const docx = (body: string) => zipSync({ 'word/document.xml': strToU8(document(body)), 'word/styles.xml': strToU8('<styles/>') })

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

it('reads a long draft full of escaped characters', () => {
  const body = Array.from({ length: 2000 }, (_, index) => paragraph(run(`甲：&amp;&lt;第${index}句&gt;&quot;`))).join('')
  expect(readWordBody(document(body)).text.split('\n')[1999]).toBe('甲：&<第1999句>"')
})

it('reads characters written as numbers, and leaves an escaped reference as text', () => {
  expect(readWordBody(document(paragraph(run('甲：&#x4E2D;&#25991; &amp;#38; &apos;')))).text).toBe("甲：中文 &#38; '")
})
