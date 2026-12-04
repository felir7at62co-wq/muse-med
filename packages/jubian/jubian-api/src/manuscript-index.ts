/** Numbered episode headings in the extracted source manuscript. */
import { episodeNumber } from './episode-number.ts'

/** Inclusive, one-based extracted-text line range; it is not a Word paragraph or page range. */
export interface ManuscriptMaterialRange { start: number; end: number }

/** An explicit episode heading and all following lines up to the next heading. */
export interface ManuscriptMaterialEpisode extends ManuscriptMaterialRange { episode: number }

/** Episode indexing reports uncertainty without treating scene numbers as episode headings. */
export interface ManuscriptMaterialEpisodeIndex {
  state: 'indexed' | 'unavailable' | 'ambiguous'
  episodes: ManuscriptMaterialEpisode[]
  issues: string[]
}

function unwrap(text: string): string {
  for (const [open, close] of [['(', ')'], ['[', ']'], ['【', '】']]) {
    if (open !== undefined && close !== undefined && text.startsWith(open) && text.endsWith(close)) {
      return text.slice(open.length, -close.length).trim()
    }
  }
  return text
}

function headingToken(line: string): string | undefined {
  return /^第\s*(.*?)\s*集(?=$|[\s:：(（【\[])/u.exec(unwrap(line))?.[1]
}

/**
 * Recognize a `第…集` episode heading line, including Markdown heading and bracket wrappers.
 * @param text - One extracted manuscript line.
 * @returns Whether the line has episode-heading form; the episode number itself may still be unreadable.
 */
export function isManuscriptEpisodeHeading(text: string): boolean {
  return headingToken(text.normalize('NFKC').trim().replace(/^#{1,6}\s*/u, '')) !== undefined
}

/**
 * Index the `第…集` sections of extracted manuscript lines; fenced code blocks never contribute headings.
 * @param lines - Extracted manuscript lines in file order.
 * @returns One-based inclusive episode ranges plus duplicate, ordering, unreadable-number and scene-number issues.
 */
export function manuscriptEpisodeIndex(lines: readonly string[]): ManuscriptMaterialEpisodeIndex {
  const headings: { episode: number; start: number }[] = [], issues: string[] = []
  let current: number | undefined, fence: { character: string; length: number } | undefined
  for (const [index, text] of lines.entries()) {
    const normalized = text.normalize('NFKC').trim()
    const marker = /^(`{3,}|~{3,})(.*)$/u.exec(normalized)
    if (fence !== undefined) {
      if (marker?.[1] !== undefined && marker[1][0] === fence.character && marker[1].length >= fence.length
        && marker[2]?.trim().length === 0) fence = undefined
      continue
    }
    if (marker?.[1]?.[0] !== undefined) {
      fence = { character: marker[1][0], length: marker[1].length }
      continue
    }
    const line = normalized.replace(/^#{1,6}\s*/u, '')
    const token = headingToken(line)
    if (token !== undefined) {
      const episode = episodeNumber(unwrap(token.trim()))
      if (episode === undefined) { issues.push(`第${index + 1}行集号无法可靠识别；请使用明确行范围。`); continue }
      if (headings.some(value => value.episode === episode)) issues.push(`第${index + 1}行重复出现第${episode}集。`)
      if (current !== undefined && episode < current) issues.push(`第${index + 1}行集号未按正文顺序递增。`)
      current = episode; headings.push({ episode, start: index + 1 })
      continue
    }
    const scene = /^(\d+)\s*[-—－]\s*\d+(?:\s|$|[.、])/u.exec(line)
    if (scene?.[1] !== undefined && Number(scene[1]) !== current) {
      issues.push(`第${index + 1}行场次集号${scene[1]}与${current === undefined ? '缺失的集标题' : `第${current}集标题`}不一致。`)
    }
  }
  return { state: headings.length === 0 ? 'unavailable' : issues.length ? 'ambiguous' : 'indexed',
    episodes: headings.map((heading, index) => ({ ...heading, end: (headings[index + 1]?.start ?? lines.length + 1) - 1 })), issues }
}
