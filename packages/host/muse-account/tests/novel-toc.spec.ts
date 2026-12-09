/** The chapter index beside an original-novel TXT: exact with the station's titles, headings otherwise, nothing when unsure. */
import { expect, it } from 'vitest'
import { novelToc } from '../src/novel-toc.ts'

// The station writes each chapter as `\n<title>\n\n<text>\n`; the text itself may hold blank lines.
const book = (chapters: [string, string][]) => chapters.map(([title, text]) => `\n${title}\n\n${text}\n`).join('')

it('places every chapter exactly from the station titles, even without 第X章 headings or with blank lines inside', () => {
  const text = book([['楔子', '雨停了。\n\n她站在门口。'], ['重逢', '他回来了。'], ['尾声', '完。']])
  expect(novelToc(text, 3, ['楔子', '重逢', '尾声'])).toEqual({ basis: 'station-titles', chapters: [
    { chapter: 1, title: '楔子', characters: 10, startLine: 2, endLine: 6 },
    { chapter: 2, title: '重逢', characters: 5, startLine: 8, endLine: 10 },
    { chapter: 3, title: '尾声', characters: 2, startLine: 12, endLine: 14 },
  ] })
  // A title the text does not hold, or a count that differs, gives no index instead of a wrong one.
  expect(novelToc(text, 3, ['楔子', '重逢', '番外'])).toBeNull()
  expect(novelToc(text, 2, ['楔子', '重逢', '尾声'])).toBeNull()
})

it('falls back to headings on lines of their own, and gives up when their count differs from the published chapters', () => {
  const text = book([['第1章 开端', '他说：“第2章的事以后再说。”'], ['第二章：转折', '第三章\n不是标题，因为后面没有空行。'], ['Chapter 3', 'end']])
  const found = novelToc(text, 3, null)
  expect(found?.basis).toBe('headings')
  expect(found?.chapters.map(chapter => [chapter.title, chapter.startLine])).toEqual([['第1章 开端', 2], ['第二章：转折', 6], ['Chapter 3', 11]])
  expect(novelToc(text, 4, null)).toBeNull()
  expect(novelToc(book([['楔子', '没有章节标题。']]), 1, null)).toBeNull()
  expect(novelToc('', 0, [])).toBeNull()
})

it('keeps an empty chapter at its title and includes the last line without a trailing newline', () => {
  expect(novelToc('开端\n\n\n尾声\n\n完。', 2, ['开端', '尾声'])).toEqual({
    basis: 'station-titles',
    chapters: [
      { chapter: 1, title: '开端', characters: 0, startLine: 1, endLine: 1 },
      { chapter: 2, title: '尾声', characters: 2, startLine: 4, endLine: 6 },
    ],
  })
})
