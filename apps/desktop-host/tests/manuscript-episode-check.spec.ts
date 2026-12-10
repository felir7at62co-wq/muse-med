/** `episode_check` counts each episode's Chinese characters, dialogue time and overlap with a base text. */
import { expect, it } from 'vitest'
import { briefEpisodeCheck, checkEpisodes, type EpisodeCheckLimits } from '../src/manuscript-episode-check.ts'

const limits: EpisodeCheckLimits = { episodeSpeechCharsPerSecond: 7, overlapShingleChars: 8, overlapMinLineChars: 6, overlapMaxExamples: 1,
  formatMaxMessages: 3 }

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

it('reports the ▲/dialogue ratio, scene count and scene numbers of another episode, under a counting version', () => {
  const text = ['第3集', '3-1 码头 夜 外', '人物：许管家', '▲许管家把账本摔在桌上，转身就走。',
    '许管家（往沙发里一靠，笑得前仰后合）：这账你也敢认？', '2-4 码头 夜 外', '▲雨下大了。', '', '第4集', '4－1 茶楼 日 内', '▲茶客散尽。'].join('\n')
  const result = checkEpisodes([{ path: 'accept.md', sha256: 'c'.repeat(64), text }], [], {}, limits)
  const [third, fourth] = result.episodes
  const action = '许管家把账本摔在桌上转身就走雨下大了'.length, dialogue = '这账你也敢认'.length
  // 2026-12-04 transcription acceptance: a long parenthetical stays in the label, and the ratio uses the same split as the counts.
  expect(third).toMatchObject({ episode: 3, dialogue_lines: 1, dialogue_chars: dialogue, action_chars: action,
    action_dialogue_ratio: Math.round(action / dialogue * 100) / 100, scene_count: 2, mismatched_scene_lines: [6] })
  expect(fourth).toMatchObject({ episode: 4, scene_count: 1, mismatched_scene_lines: [], action_dialogue_ratio: null })
  expect(result.counting_version).toBe(1)
  expect(result.totals).toMatchObject({ scene_count: 3,
    action_dialogue_ratio: Math.round((action + '茶客散尽'.length) / dialogue * 100) / 100 })
  expect(result.basis).toContain('口径版本1（counting_version），报数和验收结论注明这个版本')
  expect(result.basis).toContain('mismatched_scene_lines列出场次号第一段不是本集集号的行号')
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

it('lists every time a screenplay or its check sheet writes wrongly, with the file and line, and checks the sheet without measuring it', () => {
  const screenplay = ['第1集', '1-1 宴会厅 夜 内', '人物：沈玉兰', '▲沈玉兰抬头看门口。', '沈玉兰：对不住。'].join('\n')
  const sheet = ['# 核对单', '- 00:12.5–00:15 沈玉兰说话', '- 00:63.5 插曲歌词', '- 01:31.5–133 集尾预告', '- 01:20–01:10 切场', '- 02:75 片尾'].join('\n')
  const clean = checkEpisodes([{ path: 'new.md', sha256: 'a'.repeat(64), text: screenplay }], [], {}, limits,
    [{ path: 'sheet.md', sha256: 'b'.repeat(64), text: '- 00:12.5–00:15 沈玉兰说话' }])
  expect(clean).toMatchObject({ time_errors: [], time_error_count: 0 })
  const result = checkEpisodes([{ path: 'new.md', sha256: 'a'.repeat(64), text: screenplay }], [], {}, limits, [{ path: 'sheet.md', sha256: 'b'.repeat(64), text: sheet }])
  // The sheet is read for its times only: no section for it.
  expect(result.episodes.map(episode => episode.path)).toEqual(['new.md'])
  expect(result.time_error_count).toBe(4)
  // The list is cut at the configured number; the count stays exact.
  expect(result.time_errors).toHaveLength(3)
  expect(result.time_errors.map(error => [error.path, error.line, error.text])).toEqual([['sheet.md', 3, '00:63.5'], ['sheet.md', 4, '01:31.5–133'], ['sheet.md', 5, '01:20–01:10']])
  expect(result.time_errors[0]?.problem).toContain('秒数 63.5 不小于 60')
  expect(result.basis).toContain('time_error_count为0')
  expect(result.basis).not.toContain('不超过原片时长')
})

it('also finds a time past the source video\'s length when the length is given, in the screenplay itself too', () => {
  const text = ['第1集', '1-1 宴会厅 夜 内', '人物：沈玉兰', '▲沈玉兰抬头看门口（01:30）。', '沈玉兰（02:05.5）：对不住。'].join('\n')
  const none = checkEpisodes([{ path: 'new.md', sha256: 'a'.repeat(64), text }], [], {}, limits)
  expect(none.time_error_count).toBe(0)
  const bounded = checkEpisodes([{ path: 'new.md', sha256: 'a'.repeat(64), text }], [], { durationSeconds: 100 }, limits)
  expect(bounded.time_errors).toEqual([{ path: 'new.md', line: 5, text: '02:05.5', problem: '超过原片时长 100 秒，核对原片时间' }])
  expect(bounded.basis).toContain('不超过原片时长100秒')
})

it('returns in full only the episodes that miss a target, and the counts of those that pass', () => {
  const files = [{ path: 'new.md', sha256: 'a'.repeat(64), text: merged }]
  const targets = { minChars: 30 }
  const full = checkEpisodes(files, [], targets, limits)
  const [first, second] = full.episodes
  expect([first?.length, second?.length]).toEqual(['within', 'below'])
  const brief = briefEpisodeCheck(full, targets, false)
  expect(brief.episodes).toEqual([second])
  expect(brief.passed).toEqual([{ episode: 1, han_chars: first?.han_chars, body_han_chars: first?.body_han_chars }])
  expect(brief.totals).toEqual(full.totals)
})

it('keeps every episode when there is no target, or when a source is compared', () => {
  const files = [{ path: 'new.md', sha256: 'a'.repeat(64), text: merged }]
  const untargeted = checkEpisodes(files, [], {}, limits)
  expect(briefEpisodeCheck(untargeted, {}, false)).toBe(untargeted)
  const compared = checkEpisodes(files, files, { minChars: 30 }, limits)
  expect(briefEpisodeCheck(compared, { minChars: 30 }, true)).toBe(compared)
})
