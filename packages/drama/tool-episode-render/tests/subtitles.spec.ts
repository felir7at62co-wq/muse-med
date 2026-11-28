/** Subtitle input and the ASS script the delivery burns. */

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildAssHeader, WATERMARK_TEXT } from '../src/delivery.ts'
import { buildAssDocument, formatSrtDocument, normalizeSubtitleDisplay, parseSrtDocument, parseSrtTime, readSubtitleCues, subtitleDisplayWarnings, subtitleReviewWarnings, subtitleTextWarnings } from '../src/subtitles.ts'
import type { SubtitleCue } from '../src/types.ts'
import { cleanup, srtDocument, tempProject } from './harness.ts'

const temporary: string[] = []
const fonts = { subtitleFontFamily: 'SimHei', watermarkFontFamily: 'Microsoft YaHei' }
const ASS_DOCUMENT_HEADER = buildAssHeader(fonts)

afterEach(async () => {
  await Promise.all(temporary.splice(0).map(async (dir) => { await cleanup(dir) }))
})

/** One cue at the given second boundaries. */
function cue(index: number, startSeconds: number, endSeconds: number, text = '台词'): SubtitleCue {
  return { index, startSeconds, endSeconds, text }
}

describe('parseSrtTime', () => {
  it('reads a comma-separated timestamp', () => {
    expect(parseSrtTime('00:01:02,500', 'a.srt')).toBe(62.5)
  })

  it('reads a dot-separated timestamp', () => {
    expect(parseSrtTime(' 01:00:00.250 ', 'a.srt')).toBe(3600.25)
  })

  it('fails loud on a timestamp with the wrong field count', () => {
    expect(() => parseSrtTime('02,500', 'a.srt')).toThrow('不是 HH:MM:SS,mmm 形式')
  })

  it('fails loud on a timestamp with a non-numeric field', () => {
    expect(() => parseSrtTime('00:xx:02,500', 'a.srt')).toThrow('含有非数字字段')
  })
})

describe('parseSrtDocument', () => {
  it('reads every cue, numbering them from one', () => {
    const cues = parseSrtDocument(srtDocument([
      { start: '00:00:01,680', end: '00:00:03,580', text: '京市户口 单身' },
      { start: '00:00:03,580', end: '00:00:04,880', text: '履历干净 嘴严' },
    ]), 'a.srt')
    expect(cues).toEqual([
      cue(1, 1.68, 3.58, '京市户口 单身'),
      cue(2, 3.58, 4.88, '履历干净 嘴严'),
    ])
  })

  it('strips a byte-order mark and normalizes CRLF line endings', () => {
    const cues = parseSrtDocument('\ufeff1\r\n00:00:01,000 --> 00:00:02,000\r\n第一行\r\n', 'a.srt')
    expect(cues).toEqual([cue(1, 1, 2, '第一行')])
  })

  it('preserves multiline, punctuated and long cues while returning readability advice', () => {
    for (const text of ['第一行\n第二行', '你怎么能推人呢？', '一二三四五六七八九十甲乙丙丁戊']) {
      const cues = parseSrtDocument(`1\n00:00:01,000 --> 00:00:02,000\n${text}\n`, 'a.srt')
      expect(cues).toEqual([cue(1, 1, 2, text)])
      expect(subtitleTextWarnings(cues).join(' ')).toContain('保留当前文本')
      expect(formatSrtDocument(cues)).toContain(text)
    }
  })

  it('skips a block that is not a cue', () => {
    expect(parseSrtDocument('标题\n\n1\n00:00:01,000 --> 00:00:02,000\n正文\n', 'a.srt')).toEqual([cue(1, 1, 2, '正文')])
  })

  it('retains a timed empty cue for review', () => {
    const cues = parseSrtDocument('1\n00:00:01,000 --> 00:00:02,000\n', 'a.srt')
    expect(cues).toEqual([cue(1, 1, 2, '')])
    expect(subtitleTextWarnings(cues).join(' ')).toContain('没有显示文字')
  })

  it('counts spaces as half a character without advising on readable short cues', () => {
    expect(subtitleTextWarnings([cue(1, 1, 2, '请 跟 我 来')])).toEqual([])
  })

  it('fails loud on a malformed timestamp inside a cue', () => {
    expect(() => parseSrtDocument('1\n--> 00:00:02,000\n正文\n', 'a.srt')).toThrow('不是 HH:MM:SS,mmm 形式')
  })
})

describe('normalizeSubtitleDisplay', () => {
  it('merges literal ASS row breaks without leaving control letters in the display', () => {
    const original = [cue(1, 1.125, 2.875, String.raw`你好，\N世界！\n再见`)]
    expect(normalizeSubtitleDisplay(original)).toEqual([cue(1, 1.125, 2.875, '你好 世界 再见')])
    expect(original[0]?.text).toBe(String.raw`你好，\N世界！\n再见`)
  })

  it('removes dialogue punctuation and row breaks without mutating words, cue intervals or source', () => {
    const original = [cue(1, 39.854, 40.334, '做饭，\n好！'), cue(2, 41, 42, '亲权概率99.99%')]
    expect(normalizeSubtitleDisplay(original)).toEqual([cue(1, 39.854, 40.334, '做饭 好'), cue(2, 41, 42, '亲权概率99.99%')])
    expect(original[0]?.text).toBe('做饭，\n好！')
  })

  it('omits punctuation-only displays while preserving the original cue and its timing for review', () => {
    const long = '一二三四五六七八九十一二三四五六七八九十'
    const original = [cue(1, 1, 2, long), cue(2, 2, 3, '！')]
    expect(normalizeSubtitleDisplay(original)).toEqual([cue(1, 1, 2, long)])
    expect(original[1]).toEqual(cue(2, 2, 3, '！'))
    expect(subtitleDisplayWarnings(original).join(' ')).toContain('2.000–3.000 秒')
    expect(subtitleDisplayWarnings(original).join(' ')).toContain('勿据此认定该时段无对白')
  })

  it('removes common brackets, quotes and punctuation but preserves meaningful numeric and word separators', () => {
    const text = '[他说] "好-吧" 价格1,234.56 12:30 2026/10/30 10-20 don\'t well-known！'
    expect(normalizeSubtitleDisplay([cue(1, 1, 2, text)])[0]?.text)
      .toBe("他说 好 吧 价格1,234.56 12:30 2026/10/30 10-20 don't well-known")
  })

  it('allows all-empty display without inventing words or a timed cue', () => {
    const original = [cue(1, 3, 4, '……'), cue(2, 4, 5, '！')]
    const display = normalizeSubtitleDisplay(original)
    expect(display).toEqual([])
    expect(parseSrtDocument(formatSrtDocument(display), 'empty.srt')).toEqual([])
    expect(subtitleDisplayWarnings(original)).toHaveLength(2)
  })
})

describe('readSubtitleCues', () => {
  it('reads cues from a file', async () => {
    const project = await tempProject()
    temporary.push(project)
    const path = join(project, 'ep02.srt')
    await writeFile(path, srtDocument([{ start: '00:00:01,000', end: '00:00:02,000', text: '台词' }]), 'utf8')
    expect(await readSubtitleCues(path)).toEqual([cue(1, 1, 2, '台词')])
  })

  it('ignores empty alignment review files and legacy markers', async () => {
    const project = await tempProject()
    temporary.push(project)
    const path = join(project, 'ep02.srt')
    await writeFile(`${path}.review.txt`, '  \n', 'utf8')
    await writeFile(`${path}.blocked`, '', 'utf8')
    expect(await subtitleReviewWarnings(path)).toEqual([])
  })

  it('reports an unreadable review path instead of hiding an I/O failure', async () => {
    const project = await tempProject()
    temporary.push(project)
    const path = join(project, 'ep02.srt')
    await mkdir(`${path}.review.txt`)
    await expect(subtitleReviewWarnings(path)).rejects.toMatchObject({ code: 'EISDIR' })
  })
})

describe('formatSrtDocument', () => {
  it('writes a clean single row without changing its displayed words', () => {
    expect(formatSrtDocument([cue(1, 1, 2, '亲权概率9999')])).toContain('亲权概率9999\n')
  })

  it('writes original punctuation, multiline text and long cues with advisory findings', () => {
    for (const text of ['亲权概率99.99%', '第一行\n第二行', '一二三四五六七八九十甲乙丙丁戊']) {
      const cues = [cue(1, 1, 2, text)]
      expect(formatSrtDocument(cues)).toContain(text)
      expect(subtitleTextWarnings(cues).length).toBeGreaterThan(0)
    }
  })
})

describe('buildAssDocument', () => {
  it('writes the fixed header, one Default line per cue, and the single AI-content mark', () => {
    const document = buildAssDocument([cue(1, 1.68, 3.58, '京市户口 单身'), cue(2, 59.999, 60.5, '履历干净 嘴严')], fonts)
    expect(document.startsWith(ASS_DOCUMENT_HEADER)).toBe(true)
    const header = ASS_DOCUMENT_HEADER.split('\n')
    expect(header).toContain('Style: Default,SimHei,40,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,'
      + '0,0,0,0,100,100,-2,0,1,5,0,2,40,40,140,1')
    expect(document).toContain('Dialogue: 0,0:00:01.68,0:00:03.58,Default,,0,0,0,,京市户口 单身')
    expect(document).toContain('Dialogue: 0,0:00:60.00,0:01:00.50,Default,,0,0,0,,履历干净 嘴严')
    expect(document).toContain(`Dialogue: 1,0:00:00.00,9:59:59.00,Watermark,,0,0,0,,{\\an3\\pos(1025,1810)}${WATERMARK_TEXT}`)
    expect(document.match(/Watermark/g)).toHaveLength(2)
    expect(document.match(new RegExp(WATERMARK_TEXT, 'g'))).toHaveLength(1)
    expect(document.endsWith('\n')).toBe(true)
  })

  it('carries the AI-content mark exactly once, in the bottom-right corner, and no top-right notice', () => {
    const document = buildAssDocument([cue(1, 1.68, 3.58, '京市户口 单身')], fonts)
    const markEvents = document.split('\n').filter(line => line.startsWith('Dialogue:') && line.includes(WATERMARK_TEXT))
    expect(markEvents).toHaveLength(1)
    // \an3 anchors bottom-right, and the position sits in the lower-right quadrant of
    // the 1080x1920 canvas (x > 540, y > 960). A second mark in the same corner, or the
    // vertical top-right notice the operator removed, would fail these two lines.
    expect(markEvents[0]).toContain('{\\an3\\pos(1025,1810)}')
    const [x, y] = (/\{\\an3\\pos\((\d+),(\d+)\)\}/.exec(markEvents[0] ?? '') ?? []).slice(1).map(Number)
    expect(x).toBeGreaterThan(540)
    expect(y).toBeGreaterThan(960)
    expect(document).not.toContain('内容纯属虚构')
    expect(document).not.toContain('请勿带入现实')
    expect(document).not.toContain('\\an9')
  })

  it('keeps the AI-content mark on the last line when a cue carries a lone CR or a NUL', () => {
    const document = buildAssDocument([cue(1, 0, 1, 'a\rDialogue: 0,0:00:00.00,9:59:59.99,Default,,0,0,0,,骗\u0000b')], fonts)
    // Every CR and LF became \N and the NUL is gone, so the cue stays one event and the mark is still the last line.
    expect(document).toContain('a\\NDialogue: 0,0:00:00.00,9:59:59.99,Default,,0,0,0,,骗b')
    expect(document).not.toMatch(/[\r\u0000]/u)
    const lines = document.trimEnd().split('\n')
    expect(lines.at(-1)).toContain(WATERMARK_TEXT)
    expect(lines.filter(line => line.includes(WATERMARK_TEXT))).toHaveLength(1)
  })

  it('escapes ASS control text and preserves punctuation instead of rejecting the cue', () => {
    const document = buildAssDocument([cue(1, 0, 1, String.raw`{\fs120}放大`), cue(2, 1, 2, '来了！')], fonts)
    expect(document).toContain(String.raw`（\fs120）放大`)
    expect(document).toContain('来了！')
  })

  it('encodes multiline text within one ASS event', () => {
    const document = buildAssDocument([cue(1, 0, 1, '第一行\n第二行')], fonts)
    expect(document).toContain(String.raw`第一行\N第二行`)
    expect(document.split('\n').filter(line => line.startsWith('Dialogue: 0,'))).toHaveLength(1)
  })

  it('writes only the AI-content mark when the subtitle carries no cue', () => {
    const document = buildAssDocument([], fonts)
    expect(document).toContain('内容由AI生成')
    expect(document).not.toContain('Dialogue: 0,')
  })
})
