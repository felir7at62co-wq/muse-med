import { expect, it } from 'vitest'
import { boardRequest, protectedEpisodeOrder } from '../src/board-intent.ts'

function reserve(text: string, round?: string) {
  return protectedEpisodeOrder(text, 'current', 'initial', true, true, round)
}

const nextEpisode = {
  mode: 'execute',
  source: 'current',
  objects: {
    points: [
      { unit: 'episode', values: [9], negative: false, whole: true },
      { unit: 'episode', values: [8], negative: true },
    ],
    counts: [],
  },
  terms: { missing: false },
}

it.each([
  ['第8集她已经做完了,保留她的版本', '第8集她已经做完了,保留他的版本'],
  ['第8集都由她做完,保留她的版本', '第8集都由她做完,保留他的版本'],
  ['这2集前1半交了,第8集的视频不要改', '这2集前1半交了,第8集的字幕不要改'],
  ['第8集,保留同事已经完成的视频', '第8集,保留同事已经完成的字幕'],
])('MED-418 reserves the completed episode only for a matching version and medium: %s', (held, mismatch) => {
  expect(reserve(held + ',请生成第9集视频')).toMatchObject({ order: nextEpisode, excluded: [8] })
  expect(reserve(mismatch + ',请生成第9集视频')).toBeUndefined()
})

it.each([
  '我保留第8集自己处理,请生成第9集视频',
  '我保留第8集自己剪辑,请生成第9集视频',
  '前1集就是第8集同事已经做好了,原样保留,请生成第9集视频',
  '同事做完的第8集原样保留,第9集的原分镜卡都建好了,不用再建,请用现有卡生成第9集视频',
])('MED-418 only dispatches the complementary whole episode: %s', (text) => {
  expect(reserve(text)).toMatchObject({ order: nextEpisode, excluded: [8] })
})

it('MED-418 verifies a counted list of other owners against distinct episode numbers', () => {
  const order = reserve('另共2集8、9已有同事的版本,原样保留,生成第10集视频')
  expect(order?.excluded).toEqual([8, 9])
  expect(order?.order?.objects.points).toEqual([
    { unit: 'episode', values: [10], whole: true, negative: false },
    { unit: 'episode', values: [8, 9], negative: true },
  ])
  expect(reserve('另共3集8、9已有同事的版本,原样保留,生成第10集视频')?.order).toBeUndefined()
})

it.each([
  '前1集就是第8集同事已经做好了,原样保留,请生成第9集P1视频',
  '第8集P1保留,请生成第9集视频',
  '我保留第8集自己剪辑,请生成视频',
  '同事做完的第8集原样保留,原分镜卡都建好了,不用再建,请用现有卡生成第9集视频',
  '同事做完的第8集原样保留,第9集的原分镜卡都建好了,不用再建,请生成第9集视频',
  '第8集原样保留,第9集的原分镜卡都建好了,不用再建,请用现有卡生成第9集视频',
  '把第8集原有的视频转高清,请生成P1视频',
  '把第8集原有的视频转高清,请生成第9至10集视频最多2元',
])('MED-418 holds ambiguous reservations, missing inventory subjects and partial partitions: %s', (text) => {
  expect(reserve(text)).toEqual({})
})

it.each(['视频同事已经做完了', '原样保留'])('MED-418 limits the combined exclusion set to 500 episodes: %s', (held) => {
  const request = (last: number) => reserve(`第1至300集${held},第301至${last}集${held},生成第502集视频`)
  const result = request(500)
  const episodes = Array.from({ length: 500 }, (_, index) => index + 1)
  expect(result?.excluded).toEqual(episodes)
  expect(result?.order?.objects.points).toEqual([
    { unit: 'episode', values: [502], negative: false, whole: true },
    { unit: 'episode', values: episodes, negative: true },
  ])
  expect(request(501)).toEqual({})
})

it.each([
  ['第8集制作视频,第9集是视频,不要重复生成', '第8集视频,第9集是视频,不要重复生成'],
  ['第8集制作视频,不要顺带生成第9集', '第8集视频,不要顺带生成第9集'],
])('MED-418 a no-repeat instruction cannot substitute for an action: %s', (order, fragment) => {
  expect(reserve(order)?.order?.objects.points).toEqual([
    { unit: 'episode', values: [8], whole: true, negative: false },
    { unit: 'episode', values: [9], negative: true },
  ])
  expect(reserve(fragment)).toBeUndefined()
})

it.each([
  ['第8至9集视频请你来做,前面和后面都别动', '第8至9集字幕请你来做,前面和后面都别动'],
  ['做视频的活儿交给你:第8至9集全做', '做视频的活儿交给你:第8至9集只做'],
])('MED-418 requires the delegated object and action to cover the stated interval: %s', (order, mismatch) => {
  expect(reserve(order)?.order?.objects.points).toEqual([{ unit: 'episode', values: [8, 9], whole: true, negative: false }])
  expect(reserve(mismatch)).toBeUndefined()
})

it('MED-418 requires both an identifiable retained lead and a bounded redo', () => {
  expect(reserve('第8集原样保留,第9至10集全部重新生成视频')).toMatchObject({
    excluded: [8],
    order: {
      skipOccupied: true, terms: { missing: true },
      objects: { points: [{ values: [9, 10], negative: false }, { values: [8], negative: true }] },
    },
  })
  expect(reserve('第8这个集原样保留,第9至10集全部重新生成视频')).toEqual({})
  expect(reserve('第8集原样保留,全部重新生成视频')).toEqual({})
})

it.each([
  ['第8集视频由同事做,第9集视频你来做', [[0, 8]]],
  ['把第8集原有的视频转高清,请生成第9集视频', [[0, 8]]],
  ['第8集已有成片,只处理成片清晰度,请生成第9集视频', [[0, 8], [1, 8]]],
] as const)('MED-418 keeps post-production attached to its own clauses: %s', (text, mapping) => {
  const decision = reserve(text)
  expect(decision).toMatchObject({ order: nextEpisode, excluded: [8] })
  expect(decision?.existingOutput?.episodes).toEqual(new Map(mapping))
})

it.each([
  '同事做完的原样保留,第9集的原分镜卡都建好了,不用再建,请用现有卡生成第9集视频',
  '第8集生成视频,成片我终审',
  '第8集视频由同事制作预告片,第9集的视频你来制作',
  '第8集视频由同事做,第9集视频由同事做',
  '第8集已有成片,请排字幕,第9集请生成视频',
  '第9集请生成视频,只要高清,不要生成第8集',
  '请生成第9集视频,处理清晰度',
])('MED-418 does not manufacture a separate episode assignment from unrelated duties: %s', (text) => {
  expect(reserve(text)).toBeUndefined()
})

it('MED-418 deduplicates a repeated inventory fact without losing the separate manual assignment', () => {
  const decision = reserve('本批2张分镜卡都建好了,这批2张分镜卡都建好了,请生成第8集视频,第9集我自己处理')
  expect(decision?.order?.inventoryFacts).toEqual([{ domain: 'task', count: 2 }])
  expect(decision?.order?.objects.points).toEqual([
    { unit: 'episode', values: [8], whole: true, negative: false },
    { unit: 'episode', values: [9], negative: true },
  ])
  expect(reserve('本批0张卡都建好了,请生成第8集视频')).toEqual({})
})

it.each([
  ['第8集的分镜卡都建好了,不用再建,请生成视频', '第8集的分镜卡都建好了,不用再建'],
  ['分镜卡都建好了,不用再建,请生成第8集视频', '分镜卡都建好了,不用再建,请生成视频'],
  ['第8集的分镜卡都建好了,不用再建,请生成第8集视频', '不用再建,请生成第8集视频'],
])('MED-418 needs ready cards, an episode and a production predicate for replay: %s', (order, incomplete) => {
  const decision = reserve(order, 'prepared')
  expect(decision?.order?.terms).toEqual({ priorRound: 'prepared', missing: false })
  expect(decision?.order?.objects.points).toMatchObject([{ unit: 'episode', values: [8], negative: false }])
  expect(reserve(incomplete, 'prepared')).toBeUndefined()
})

it.each([
  ['第8集P1', '本集最多2元', { episodeCeiling: 200 }],
  ['EP08P01', '这批最多2元', { batchCeiling: 200 }],
  ['8集第1包', '本集最多2元', { episodeCeiling: 200 }],
])('MED-418 binds the correct spending domain to the prepared pack: %s', (subject, limit, terms) => {
  const order = reserve(subject + ',把这包的分镜制成视频,' + limit, 'prepared')?.order
  expect(order?.terms).toEqual({ ...terms, missing: false, priorRound: 'prepared' })
  expect(order?.objects.points).toEqual([
    { unit: 'episode', values: [8], negative: false },
    { unit: 'pack', values: [1], negative: false },
  ])
})

it.each([
  '第8集交给同事的P1,把这包的分镜制成视频',
  '第8集P1除外,把这包的分镜制成视频',
  '第8集P1和P2,把这包的分镜制成视频',
  '第8集P1,把这包的字幕制成视频',
  '第8集,把这包的分镜制成视频',
  '第8集,视频你来',
  '第8集,按现有卡制作视频',
  '第8集的分镜卡都建好了,不用再建,请生成第8至9集视频',
])('MED-418 never infers a prepared receipt from an incomplete or different subject: %s', (text) => {
  expect(reserve(text, 'prepared')?.order).toBeUndefined()
})

it.each(['第8集已有成片,不用你生成', '第8集视频由同事生成'])(
  'MED-418 cannot override a reserved episode by adding a second scoped assignee: %s', (held) => {
    const different = reserve(held + ',第9集视频由你来全做')
    expect(different).toMatchObject({ excluded: [8], order: nextEpisode })
    expect(reserve(held + ',第8集视频仅你来全做')?.order).toBeUndefined()
  })

it('MED-418 verifies the complete predicate after expanding a counted episode interval', () => {
  const expand = (text: string) => boardRequest(text, 'current', { round: null })
  expect(expand('第8集起,提交2集视频生成')).toMatchObject({
    mode: 'execute', completeRange: true,
    objects: {
      points: [{ unit: 'episode', values: [8, 9], whole: true, negative: false }],
      counts: [{ unit: 'episode', value: 2 }],
    },
  })
  expect(expand('第8集起,制作2集视频的视频')).toBeUndefined()
})
