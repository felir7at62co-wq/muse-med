/** The chapter index written beside an original-novel TXT: each chapter's number, title, length and line range. */

/** One chapter of the TXT. Lines count from 1; `endLine` is the chapter's last non-blank line. */
export interface NovelTocChapter {
  readonly chapter: number
  readonly title: string
  /** Characters of the chapter's text without whitespace, the way the station counts a chapter. */
  readonly characters: number
  readonly startLine: number
  readonly endLine: number
}

/** How the chapter starts were found: from the station's own titles, or from chapter headings in the text. */
export type NovelTocBasis = 'station-titles' | 'headings'

/** A heading such as 第十二章, 第12回 or Chapter 12 on a line of its own. */
const HEADING = /^(?:第[0-9零〇一二两三四五六七八九十百千万]{1,9}[章回节]|chapter\s*\d{1,6})(?:[\s:：、.．·-].{0,60})?$/iu

const charactersOf = (lines: readonly string[]): number => Array.from(lines.join('').replace(/\s/gu, '')).length

/**
 * Index the chapters of a TXT the station assembled as `\n<title>\n\n<text>\n` per chapter.
 * @param text - The whole TXT.
 * @param chapterCount - Chapters the station published.
 * @param titles - The station's chapter titles in order, when it gives them; without them headings in the text are used.
 * @returns The index, or null when the chapter starts cannot be found exactly `chapterCount` times.
 */
export function novelToc(text: string, chapterCount: number, titles: readonly string[] | null):
  { basis: NovelTocBasis; chapters: NovelTocChapter[] } | null {
  const lines = text.split('\n')
  // A chapter's title line stands between a blank line before it (or the file start) and a blank line after it.
  const framed = (index: number) => (index === 0 || lines[index - 1]?.trim() === '') && lines[index + 1]?.trim() === ''
  const starts: { index: number; title: string }[] = []
  if (titles !== null) {
    if (titles.length !== chapterCount) return null
    let from = 0
    for (const title of titles) {
      const heading = title.trim()
      let found = -1
      for (let index = from; index < lines.length; index += 1) {
        if (lines[index]?.trim() === heading && framed(index)) { found = index; break }
      }
      if (found < 0) return null
      starts.push({ index: found, title: heading })
      from = found + 1
    }
  } else {
    lines.forEach((line, index) => {
      const title = line.trim()
      if (HEADING.test(title) && framed(index)) starts.push({ index, title })
    })
  }
  if (starts.length !== chapterCount || chapterCount === 0) return null
  const chapters = starts.map(({ index: start, title }, position) => {
    const body = lines.slice(start + 1, starts[position + 1]?.index)
    const lastLine = body.findLastIndex(line => line.trim() !== '')
    return { chapter: position + 1, title, characters: charactersOf(body.slice(0, lastLine + 1)),
      startLine: start + 1, endLine: start + lastLine + 2 }
  })
  return { basis: titles === null ? 'headings' : 'station-titles', chapters }
}
