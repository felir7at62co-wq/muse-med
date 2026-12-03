/** `episode_check` counts each episode's Chinese characters, dialogue time and overlap with a base text. */
import { expect, it } from 'vitest'
import { checkEpisodes, type EpisodeCheckLimits } from '../src/manuscript-episode-check.ts'

const limits: EpisodeCheckLimits = { episodeSpeechCharsPerSecond: 7, overlapShingleChars: 8, overlapMinLineChars: 6, overlapMaxExamples: 1 }

const merged = [
  '第1集',
  '1-1 宴会厅 夜 内',
  '人物：沈玉兰、沈曼妮',
  '▲沈曼妮端着两盏桂花酿快步走来。',
  '沈曼妮（笑）：姐，尝尝，今年的新酿。',
  '沈玉兰：对不住，我这手也不太稳。',
  '',
  '第2集',
  '2-1 绣坊 日 内',
  '人物：沈玉兰',
  '▲沈玉兰把绣绷放下，抬头看门口。',
].join('\n')

it('measures every episode of a merged file in Chinese characters only, with dialogue time as a lower bound', () => {
  const result = checkEpisodes([{ path: 'new.md', sha256: 'a'.repeat(64), text: merged }], [],
    { minChars: 30, maxChars: 60, minSeconds: 3 }, limits)
  expect(result.episodes.map(episode => episode.episode)).toEqual([1, 2])
  const [first, second] = result.episodes
  // Speaker labels and the parenthetical note are not dialogue; the heading line is not counted at all.
  expect(first).toMatchObject({ path: 'new.md', start_line: 1, end_line: 7, dialogue_lines: 2, action_lines: 1,
    dialogue_chars: '姐尝尝今年的新酿对不住我这手也不太稳'.length, action_chars: '沈曼妮端着两盏桂花酿快步走来'.length,
    length: 'within', seconds: 'needs_action_time' })
  expect(first?.dialogue_seconds).toBe(Math.round(18 / 7 * 10) / 10)
  // The total counts every Chinese character, as the quality standard's count does: heading, names and notes included.
  expect(first).toMatchObject({ han_chars: 54, body_han_chars: 54 - '第集'.length, label_chars: '沈曼妮笑沈玉兰'.length })
  // 2026-12-01 adaptation team: every part of the count is listed, so a total that surprises can be traced.
  expect(first).toMatchObject({ heading_chars: '第集'.length, scene_chars: '宴会厅夜内'.length, cast_chars: '人物沈玉兰沈曼妮'.length,
    marker_chars: 0, other_chars: 0 })
  const parts = (episode: typeof first) => (episode?.dialogue_chars ?? 0) + (episode?.action_chars ?? 0) + (episode?.label_chars ?? 0)
    + (episode?.heading_chars ?? 0) + (episode?.scene_chars ?? 0) + (episode?.cast_chars ?? 0) + (episode?.marker_chars ?? 0)
    + (episode?.other_chars ?? 0)
  expect(parts(first)).toBe(first?.han_chars)
  expect(parts(second)).toBe(second?.han_chars)
  expect(first?.overlap).toBeUndefined()
  expect(second).toMatchObject({ episode: 2, han_chars: 24, body_han_chars: 24 - '第集'.length, dialogue_chars: 0, length: 'below', seconds: 'needs_action_time' })
  expect(result.totals).toMatchObject({ episodes: 2, body_han_chars: 74, within: 1, below: 1, above: 0, needs_action_time: 2 })
  expect(result.basis).toContain('只计量，不改稿、不拦交付')
  expect(result.basis).toContain('body_han_chars是去掉「第N集」标题、标题以下的正文汉字')
  expect(result.basis).toContain('heading_chars（「第N集」标题）、scene_chars（场次行）')
})

it('counts Markdown-formatted cast rows in the cast total', () => {
  const result = checkEpisodes([{ path: 'one.md', sha256: 'b'.repeat(64), text: '第1集\n__人物：甲、乙__' }], [], {}, limits)
  expect(result.episodes[0]).toMatchObject({ cast_chars: 4, other_chars: 0 })
})

it('measures a file without episode headings as one unit and marks no target when none is given', () => {
  const result = checkEpisodes([{ path: 'one.md', sha256: 'b'.repeat(64), text: '▲门开了。\n甲：你来了。' }], [], {}, limits)
  expect(result.episodes).toHaveLength(1)
  expect(result.episodes[0]).toMatchObject({ episode: null, start_line: 1, end_line: 2, length: 'no_target', seconds: 'no_target' })
})

it('reports shared runs separately for dialogue and action and lists lines kept unchanged from the base', () => {
  const base = [
    '第1集', '1-1 宴会厅 夜 内', '人物：容遇、容若瑶',
    '▲容若瑶端着两只红酒杯快步走来。',
    '容遇：对不住，我这手也不太稳。',
  ].join('\n')
  const result = checkEpisodes([{ path: 'new.md', sha256: 'a'.repeat(64), text: merged }],
    [{ path: 'base.md', sha256: 'c'.repeat(64), text: base }], {}, limits)
  const overlap = result.episodes[0]?.overlap
  expect(overlap?.unchanged_lines).toBe(1)
  expect(overlap?.examples).toEqual([{ line: 6, kind: 'dialogue', text: '沈玉兰：对不住，我这手也不太稳。' }])
  expect(overlap?.dialogue_percent).toBeGreaterThan(0)
  expect(overlap?.action_percent).toBe(0)
  // A shared stretch is reported with its words and line, so a small percentage can be traced.
  expect(overlap?.shared_spans).toBe(1)
  expect(overlap?.span_examples).toEqual([{ line: 6, kind: 'dialogue', text: '对不住我这手也不太稳' }])
  // An episode with no dialogue runs has no dialogue percentage rather than a zero.
  expect(result.episodes[1]?.overlap?.dialogue_percent).toBeNull()
  expect(result.basis).toContain('8字连续汉字串')
})
