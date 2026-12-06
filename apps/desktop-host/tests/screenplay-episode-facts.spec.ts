/** Literal per-episode structure facts and screenplay-format violations of video-sourced screenplays. */
import { expect, it } from 'vitest'
import { screenplayFacts, timeNotationErrors, timeNotationProblems } from '../src/screenplay-episode-facts.ts'

const limits = { formatDominantSpeakerMinLines: 4, formatDominantSpeakerShare: 0.9, formatRepeatedSceneEpisodes: 3, formatMaxMessages: 20 }
const valid = [
  '第1集', '1-1 街头古玩摊 日 外', '人物：林墨、刘老四、金蟾（VO）',
  '▲林墨蹲在摊前，盯着压报纸的铜蛤蟆。', '金蟾 VO：小伙子别走！', '林墨 OS：四百万的宝石。', '刘老四（眯眼）：小兄弟看上哪件了？',
  '【下集钩子】', '▲刘老四一把按住铜蛤蟆。',
  '', '第2集', '2-1 街头古玩摊 日 外', '人物：林墨、刘老四', '▲林墨指着铜蛤蟆。', '林墨：这个怎么卖？',
].join('\n')

it('counts scenes, actions, dialogue and speakers of a conforming screenplay without errors', () => {
  const facts = screenplayFacts(valid, limits)
  expect(facts.error_count).toBe(0)
  expect(facts.episodes.map(episode => [episode.episode, episode.scenes, episode.action_lines, episode.dialogue_lines]))
    .toEqual([[1, 1, 2, 3], [2, 1, 1, 1]])
  expect(facts.episodes[0]?.speakers).toEqual([{ name: '金蟾', lines: 1 }, { name: '林墨', lines: 1 }, { name: '刘老四', lines: 1 }])
})

it.each(['内', '外'])('warns, without failing, when a leftover day-or-night marker asks for a guess for an %s scene', (setting) => {
  const text = `第1集\n1-1 室内（地点待核） 日夜待核 ${setting}\n人物：甲\n▲甲看着桌上的白纸。\n甲：先核对。`
  const facts = screenplayFacts(text, limits)
  expect(facts.error_count).toBe(0)
  expect(facts.warning_count).toBe(1)
  expect(facts.episodes[0]).toMatchObject({ scenes: 1, action_lines: 1, dialogue_lines: 1,
    errors: [], warnings: [expect.stringContaining('写着日夜待核；按画面和前后场次写日或夜')] })
})

it.each(['傍晚', '清晨', '晨', '早晨', '黄昏', '凌晨', '上午', '中午', '下午', '午后', '白天', '夜晚', '昏'])(
  'warns, without failing, when a scene heading writes the time of day as %s instead of 日 or 夜', (word) => {
    const facts = screenplayFacts(`第1集\n1-1 客厅 ${word} 内\n人物：甲\n▲甲看着桌上的白纸。\n甲：先核对。`, limits)
    expect(facts.error_count).toBe(0)
    expect(facts.warning_count).toBe(1)
    expect(facts.episodes[0]?.warnings).toEqual([expect.stringContaining(`写着「${word}」；场次行日夜只取「日」或「夜」，按画面光线归成其一`)])
  })

it('does not warn for a scene heading that already writes 日 or 夜', () => {
  for (const time of ['日', '夜']) {
    const facts = screenplayFacts(`第1集\n1-1 客厅 ${time} 内\n人物：甲\n▲甲看着桌上的白纸。\n甲：先核对。`, limits)
    expect(facts).toMatchObject({ error_count: 0, warning_count: 0 })
  }
})

it.each([
  ['a scene without a cast line', '第1集\n1-1 门口 日 外\n▲甲开门。\n甲：进来。', '下一行不是「人物：」行'],
  ['a placeholder speaker', '第1集\n1-1 门口 日 外\n人物：甲\n▲甲开门。\n某人：进来。', '是占位名'],
  ['a speaker outside the cast line', '第1集\n1-1 门口 日 外\n人物：甲\n▲甲开门。\n乙：进来。', '不在本场「人物：」行里'],
  ['an episode without action lines', '第1集\n1-1 门口 日 外\n人物：甲\n甲：进来。', '没有一行▲动作'],
  ['a bare trailing hook marker', '第1集\n1-1 门口 日 外\n人物：甲\n▲甲开门。\n【下集钩子】', '最后一行'],
  ['a scene heading without time and setting', '第1集\n1-1 门口\n人物：甲\n▲甲开门。', '缺少日/夜与内/外'],
  ['an unconfirmed time without interior or exterior', '第1集\n1-1 门口 日夜待核\n人物：甲\n▲甲开门。', '缺少日/夜与内/外'],
  ['an arbitrary time placeholder', '第1集\n1-1 门口 随便填 内\n人物：甲\n▲甲开门。', '缺少日/夜与内/外'],
  ['body before the first scene', '第1集\n▲甲开门。\n1-1 门口 日 外\n人物：甲\n▲甲进屋。', '正文出现在第1集第一个场次标题之前'],
  ['a document without episode headings', '1-1 门口 日 外\n人物：甲\n▲甲开门。', '没有可识别的「第N集」标题'],
  ['a scene number of another episode', '第1集\n2-1 门口 日 外\n人物：甲\n▲甲开门。', '场次集号2与第1集标题不一致'],
])('reports %s as a format error', (_name, text, message) => {
  const facts = screenplayFacts(text, limits)
  expect(facts.error_count).toBeGreaterThan(0)
  expect([...facts.errors, ...facts.episodes.flatMap(episode => episode.errors)].join('\n')).toContain(message)
})

it.each(['乙（VO）：进来。', '乙 VO：进来。', '乙（OS）：进来。', '乙（画外）：进来。', '乙（画外音）：进来。', '乙（电话里）：进来。', '乙(电话)：进来。',
  '**乙（电话那头）**：进来。'])('does not report an off-screen speaker such as %s that the cast line leaves out', (line) => {
  const facts = screenplayFacts(`第1集\n1-1 门口 日 外\n人物：甲\n▲甲开门。\n${line}`, limits)
  expect(facts).toMatchObject({ error_count: 0, warning_count: 0 })
})

it('still reports a speaker outside the cast line whose label only carries a stage direction', () => {
  const facts = screenplayFacts('第1集\n1-1 门口 日 外\n人物：甲\n▲甲开门。\n乙（冷笑）：进来。', limits)
  expect(facts.errors.concat(facts.episodes.flatMap(episode => episode.errors)).join('\n')).toContain('说话人「乙」不在本场「人物：」行里')
})

it('keeps a hook marker followed by source content and non-cast labels such as subtitles', () => {
  const facts = screenplayFacts('第1集\n1-1 门口 夜 内\n人物：甲\n▲甲开门。\n字幕：三年后\n【下集钩子】甲：你回来了？', limits)
  expect(facts.error_count).toBe(0)
})

it('warns about a dominant speaker, repeated single-scene episodes, scenes without action and unclassified lines', () => {
  const episode = (number: number, extra = '') => `第${number}集\n${number}-1 街头古玩摊 日 外\n人物：林墨、刘老四\n▲林墨开口。\n`
    + '林墨：一。\n林墨：二。\n林墨：三。\n林墨：四。' + extra
  const text = [episode(1), episode(2), episode(3), episode(4, '\n4-2 店内 日 内\n人物：林墨\n林墨：五。\n这是一行散文。')].join('\n')
  const facts = screenplayFacts(text, limits)
  const warnings = [...facts.warnings, ...facts.episodes.flatMap(item => item.warnings)].join('\n')
  expect(facts.error_count).toBe(0)
  expect(warnings).toContain('第1–3集都只有一个场次「街头古玩摊 日 外」')
  expect(warnings).toContain('4句台词里有4句标为「林墨」')
  expect(warnings).toContain('场次「店内 日 内」没有▲动作行')
  expect(warnings).toContain('既不是▲动作行')
})

it('caps message texts while keeping exact counts', () => {
  const text = `第1集\n1-1 门口 日 外\n人物：甲\n▲甲开门。\n${Array.from({ length: 30 }, (_, index) => `乙${index}：话。`).join('\n')}`
  const facts = screenplayFacts(text, { ...limits, formatMaxMessages: 5 })
  expect(facts.episodes[0]?.error_count).toBe(30)
  expect(facts.episodes[0]?.errors).toHaveLength(5)
  expect(facts.error_count).toBe(30)
})

it.each([
  ['00:63.5', '秒数 63.5 不小于 60'],
  ['01:60', '秒数 60 不小于 60'],
  ['01:31.5–133', '范围后半写成了总秒数'],
  ['01:31.5–5', '范围后面比前面小'],
  ['01:20–01:10', '范围后面比前面小'],
  ['１０：７０', '秒数 70 不小于 60'],
])('finds the wrong time %s and says what to do', (written, problem) => {
  const found = timeNotationProblems(`核对：${written} 处`)
  expect(found.length).toBeGreaterThan(0)
  expect(found.map(item => item.problem).join('')).toContain(problem)
})

it.each(['00:12.5', '01:03.5–01:09', '12:59', '01:31.5–33', '晚上 20:30 到家', '比例 16:9', '1:2:3', '共 3 分 20 秒', '第 12.5 秒'])('accepts %s', (written) => {
  expect(timeNotationProblems(written)).toEqual([])
})

it('reports each wrong time once per line, in line order with one-based lines, and checks the source length only when given', () => {
  expect(timeNotationProblems('00:63.5、00:63.5 和 00:64')).toEqual([
    { text: '00:63.5', problem: '秒数 63.5 不小于 60，「分:秒」里的秒数要小于 60，满 60 秒进到分钟' },
    { text: '00:64', problem: '秒数 64 不小于 60，「分:秒」里的秒数要小于 60，满 60 秒进到分钟' }])
  expect(timeNotationErrors(['好', '00:63.5 坏', '', '01:20–01:10'])).toMatchObject([{ line: 2, text: '00:63.5' }, { line: 4, text: '01:20–01:10' }])
  expect(timeNotationProblems('00:59 和 03:00', 100)).toEqual([{ text: '03:00', problem: '超过原片时长 100 秒，核对原片时间' }])
  expect(timeNotationProblems('03:00')).toEqual([])
  // Probe lengths are rounded, so a time within a second of the length is not beyond it.
  expect(timeNotationProblems('01:40.9', 100)).toEqual([])
})

it('makes a wrong time in an episode, or before the first heading, a format error with its line', () => {
  const text = ['核对：00:63.5', valid.split('\n')[0], '1-1 街头古玩摊 日 外', '人物：林墨', '▲林墨看着摊前，01:20–01:10。', '林墨：好。'].join('\n')
  const facts = screenplayFacts(text, limits)
  expect(facts.errors).toEqual(['第1行时间「00:63.5」：秒数 63.5 不小于 60，「分:秒」里的秒数要小于 60，满 60 秒进到分钟。'])
  expect(facts.episodes[0]?.errors).toEqual(['第5行时间「01:20–01:10」：范围后面比前面小，范围要前小后大。'])
  expect(facts.error_count).toBe(2)
  expect(screenplayFacts(valid, limits).error_count).toBe(0)
})
