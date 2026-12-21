import { expect, it } from 'vitest'
import { narrowPlan, operatorParts, operatorProof, operatorRequest, preparedSelection, proposalRelation, replacementPack,
  revisePack, statusAside, withinSelection } from '../src/operator-boundary.ts'
import { neutralVideoAssignment } from '../src/episode-order.ts'
import { physicalShots } from '../src/native.ts'
import { uniqueShot } from '../src/ordered-cards.ts'

const select = (text: string) => operatorRequest(text.normalize('NFKC'), 'operator')
const pack = { unit: 'pack' as const, episode: 8, include: [1], exclude: [] }
const live = { source: 'operator', slices: [pack], missing: false }

it('locates operator clauses and limits independently of the proposed card list', () => {
  const proof = operatorProof('第8集视频请生成,另列出涉及的道具素材清单,本次最多6元', 'turn')
  expect(proof.boundary).toMatchObject({ batchCeiling: 600, slices: [{ episode: 8, unit: 'episode' }] })
  expect(proof.evidence.clauses).toMatchObject([
    { index: 1, roles: ['object', 'action'] }, { index: 2, roles: ['read_or_quote'] }, { index: 3, roles: ['settings'] },
  ])
  const blocked = operatorProof('等我批准才生成第8集,跳过P2,列出素材清单', 'new')
  expect(blocked.boundary).toBeUndefined()
  expect(blocked.evidence.clauses[0]?.roles).toContain('condition')
  expect(blocked.evidence.clauses[1]?.roles).toContain('restriction')
  expect(blocked.evidence.missing).toEqual(['immediate_action'])
  expect(operatorProof('《'.repeat(2049), 'limit').evidence.clauses).toEqual([])
  expect(select('把第8、10和12集做成正片')?.slices.map(row => row.episode)).toEqual([8, 10, 12])
  expect(select('再加12集做成正片')).toBeUndefined()
  expect(select('第8集的模型用 happywan 的 480p，按现有素材和声线提交生成')).toMatchObject({
    modelId: 'happywan', resolution: '480p',
  })
  expect(select('生成第8集，列出素材成本')).toBeUndefined()
  expect(select('第8集出成片，第9集只生成P2')?.slices).toEqual([
    { episode: 8, unit: 'episode', include: [], exclude: [] }, { ...pack, episode: 9, include: [2] },
  ])
  expect(select('第8集出成片，生成第8集P2')).toBeUndefined()
  expect(select('第8集P1，第9集，请直接生成视频')?.slices).toEqual([pack, { episode: 9, unit: 'episode', include: [], exclude: [] }])
  expect(select('第8集P1，第9集，生成视频，提交视频')).toBeUndefined()
  expect(select('第8集P1，第9集只预览，生成视频')).toBeUndefined()
  expect(select('第8集生成包，第9集生成P2')).toBeUndefined()
  expect(select('第8集出成片，等确认再生成第9集P2')).toBeUndefined()
})

it('distinguishes comments on reviewed inputs, a complete inventory and a withdrawn subject', () => {
  const read = (text: string) => proposalRelation(text, 'next', undefined, 'preview', 9)
  expect(read('预览我已经看过了,给第8集的P2下单。')).toMatchObject({ priorRound: 'preview', slices: [{ include: [2] }] })
  expect(read('按当前选好的模型,把第8集现有分镜卡全都出成片,做好我来审片。')).toMatchObject({ selectedModel: true })
  expect(read('第8集、第10集,加起来5张分镜卡,全部生成视频。')).toMatchObject({
    inventoryCount: 5, slices: [{ episode: 8 }, { episode: 10 }],
  })
  for (const text of [
    '预览我已看过了,第8集等我点头再下单。', '第8集只出预览,用当前选好的模型', '第8集出成片,用当前选好的模型要多少钱?',
    '第8集,合计3张,合计5张,全部生成视频', '第8集,共0张,全部生成视频', '第8集,共3张,生成视频',
    '第8集P1,共3张,全部生成视频', '第8集这2张,共3张,全部生成视频', '原先那集先放着,生成第8集',
    '原先那集先放着,改为生成第9集', '原先那集先放着,改为生成第8集,但领导批准以后才做',
  ]) expect(read(text), text).toBeUndefined()
  expect(proposalRelation('原先那集先放着,改为生成第8集', 'next')).toBeUndefined()
})

it('binds independent proposal terms only within the same restrictions and round', () => {
  const prepared = preparedSelection('先准备第8集P1和P3的预览', 'prep')
  const request = '按现有预览直接提交生成视频'
  expect(proposalRelation(request, 'next', prepared, 'prep')?.priorRound).toBe('prep')
  expect(proposalRelation(request, 'next', prepared, 'old')).toBeUndefined()
  expect(proposalRelation(request, 'next')).toBeUndefined()
  const both = preparedSelection('先准备第8集P1和第9集P3的预览', 'prep')
  expect(proposalRelation(request + ',每集上限2元', 'next', both, 'prep')).toBeUndefined()
  expect(proposalRelation('生成第8集,跳过第9集生成视频', 'next')).toBeUndefined()
  expect(proposalRelation('生成第8集第1张和最后1张', 'next')?.slices)
    .toEqual([{ ...pack, unit: 'position', include: [1, 3] }])
  expect(proposalRelation('生成第8集第3张和最后1张', 'next')).toBeUndefined()
  const subset = proposalRelation('第8集第1张卡与第3张卡生成视频,剩下的只要预览', 'next')
  expect(subset?.slices).toEqual([{ ...pack, unit: 'ordinal', include: [1, 3] }])
  expect(proposalRelation('第8集的分包都给我生成视频', 'next')?.slices[0]?.unit).toBe('episode')
  expect(proposalRelation('请提交第8集的P1和第8集的P3这2包,本次最多6元', 'next')?.batchCeiling).toBe(600)
  for (const text of ['第8集生成视频,其他只预览', '第8集的分镜卡都生成', '生成第8集P1和第8集P3,等审批后再做',
    '生成第8集P1和第8集P3,项目预算待定', '只预览第8集P1和第8集P3', '第8集P1生成视频,第8集P2延期',
    '第8集P1做成视频,第9集还在考虑', '提交第8集P1和第8集P3,本次最多0元', '第8集P1生成,共2包共3包',
    '第8集P1生成视频,核对第9集是否也能提交', '生成第8和第9集,每集最多3元', '提交第8集P1 2', '引用“给第8集出片”']) {
    expect(proposalRelation(text, 'next'), text).toBeUndefined()
  }
})

it('keeps each operand and its exception attached to the original episode', () => {
  expect(select('P1和P3请给第8集出视频')?.slices).toEqual([{ ...pack, include: [1, 3] }])
  expect(select('第8集第1、3张拍成视频，其他卡不要动')?.slices).toEqual([{ ...pack, unit: 'ordinal', include: [1, 3] }])
  expect(select('请把第8集前2张做成视频，最后给我审片')?.slices).toEqual([{ ...pack, unit: 'ordinal', include: [1, 2] }])
  expect(select('第8集P2到P4先不做，其余都生成')?.slices).toEqual([{ ...pack, include: [], exclude: [2, 3, 4] }])
  expect(select('第8集排除P2和P4，其余都生成')?.slices).toEqual([{ ...pack, include: [], exclude: [2, 4] }])
  expect(select('生成EP8-P2，别动其他集')?.slices).toEqual([{ ...pack, include: [2] }])
  expect(select('生成第8集，其他集先别做')?.slices).toHaveLength(1)
  expect(select('提交第8集P1；第9集P2出正片')?.slices.map(row => row.include)).toEqual([[1], [2]])
  expect(select('请送去生成第2、5、8集')?.slices.map(row => row.episode)).toEqual([2, 5, 8])
  expect(select('请提交第4、第6、第8集这3集')?.slices.map(row => row.episode)).toEqual([4, 6, 8])
  expect(select('请把8集统1制作')?.slices.map(row => row.episode)).toEqual([8])
  expect(select('请把8集的2号包按现有素材做成视频')?.slices).toEqual([{ ...pack, include: [2] }])
  expect(select('给我把8集每1个分包都做成片')?.slices.map(row => row.unit)).toEqual(['episode'])
  expect(select('第8集P2先别做，请把第8集P1卡片送去生成')?.slices).toEqual([{ ...pack, exclude: [2] }])
  expect(select('生成第8集P1和P2，第8集P2先不做')?.slices).toEqual([{ ...pack, include: [1, 2], exclude: [2] }])
  expect(select('第8集P2不做，其余，直接生成')?.slices).toEqual([{ ...pack, include: [], exclude: [2] }])
  expect(select('生成第8集首张和最后1张')?.slices).toEqual([{ ...pack, unit: 'position', include: [1, 3] }])
  expect(select('第8集只生成镜头3')?.slices).toEqual([{ ...pack, unit: 'shot', include: [3] }])
  expect(neutralVideoAssignment('交给同事负责')).toBe(false)
})

it('cannot infer missing labels, collapse conflicting coordinates or treat a count as permission', () => {
  for (const invalid of ['生成P2', '生成P2的第8集和第9集', '生成第8集-P1和2和第9集', '生成P1集', '生成第8集到P3',
    '第8集先暂停P2,生成第9集', '第8集先暂停，P2先生成', '第8集P2和第9集都生成', '第8集P2与第1张都生成', '第8集P2,还有要生成的P2',
    '生成第8集P1共2包', '生成第8集P1共1包共1包', '生成8集', '生成第8集的包', '生成第8集P1和P3共3包',
    '生成第8集已暂停，第9集', '生成第8集先暂停，另有第9集', '第8集生成过', '那批卡先生成视频',
    '生成第8集P2至P1', '生成第8集P2和P2', '生成第8集P1并生成第8集P2', '生成第8集P1，P1先不做',
    '先生成第8集，至于第9集另议', '只是生成123', '生成第8集，预算上限0元',
    '生成第8集，告诉我第9集P1的情况', '先核对第9集通过后才生成第8集', '请核对第8集能否生成',
    '生成第8集，核对第0集的资产', '做完告诉我第9集缺什么资产', '生成第8集，做完标记第9集缺口',
    '生成第8集，排除P2', '生成第8集，排除P2，其他都不要做', '先查看第9集资产，再生成第8集']) {
    expect(select(invalid), invalid).toBeUndefined()
    expect(proposalRelation(invalid.normalize('NFKC'), 'turn'), invalid).toBeUndefined()
  }
  for (const text of ['第8集和第11集，共3集都给我生成', '请你制作8集', '只生成前8集', '8集先准备字幕，我来确认后再下单',
    '准备8集，帮我做字幕', '把8集送去生成，配乐我自己来，但先别付费', '请生成第8集，先等我做好配乐',
    '请生成第1至500集和第501集', '拿第8集3包生成视频', '8集拍出来了', '生成第8集的素材', '这2包生成视频']) {
    expect(select(text), text).toBeUndefined()
    expect(proposalRelation(text.normalize('NFKC'), 'turn'), text).toBeUndefined()
  }
  const prior = { round: 'prepare', episode: 8 }
  expect(operatorRequest('就按上面这批，直接提交生成视频', 'next', prior)).toMatchObject({ priorRound: prior.round, slices: [{ episode: 8 }] })
  expect(operatorRequest('这批分镜卡就生成视频', 'next', prior)).toMatchObject({ priorRound: prior.round })
  expect(operatorRequest('只生成P1', 'next', prior)).toMatchObject({ priorRound: prior.round, slices: [pack] })
  expect(operatorRequest('刚才准备好的卡和第9集都生成', 'next', prior)).toBeUndefined()
  const pair = preparedSelection('先准备第8集P1和P3的预览', prior.round)
  expect(operatorRequest('把刚才这2包提交生成，字幕我来', 'next', pair)?.slices).toEqual([{ ...pack, include: [1, 3] }])
  expect(operatorRequest('只生成P1', 'next', pair)?.slices).toEqual([pack])
  expect(operatorRequest('只生成P2', 'next', pair)).toBeUndefined()
  const across = preparedSelection('先准备第8集P1和第9集P3的预览', prior.round)
  expect(operatorRequest('提交这批预览', 'next', across)?.slices).toEqual([pack, { ...pack, episode: 9, include: [3] }])
  expect(operatorRequest('只生成P1', 'next', across)).toBeUndefined()
  expect(operatorRequest('提交这批预览,每集上限6元', 'next', across)).toBeUndefined()
  expect(operatorRequest('这批预览等我确认才提交', 'next', pair)).toBeUndefined()
  expect(operatorRequest('提交这批预览和第9集', 'next', pair)).toBeUndefined()
  expect(preparedSelection('先准备第8集P1和第2镜的预览', prior.round)).toBeUndefined()
  expect(preparedSelection('先准备第8集,跳过第9集', prior.round)).toBeUndefined()
})

it('distinguishes a selected set from paid work and does not reinterpret a count as an ordinal', () => {
  expect(preparedSelection('第8、9集', 'old')?.targets?.slices.map(row => row.episode)).toEqual([8, 9])
  expect(preparedSelection('第8、9集P2', 'old')).toBeUndefined()
  expect(operatorParts.groupsOf('第8集前2张到第3张', true)).toBeUndefined()
  expect(operatorParts.groupsOf('第8集第2张到后3张', true)).toBeUndefined()
  expect(operatorParts.readSettings('第8集,模型abc', true)).toBeUndefined()
  expect(operatorParts.readSettings('使用xy,abc480p', true)).toBeUndefined()
  const choice = preparedSelection('先选第8集P1', 'old')
  expect(operatorRequest('生成这批卡', 'now', choice)).toBeUndefined()
  expect(operatorRequest('生成P2', 'now', choice)).toBeUndefined()
  expect(operatorRequest('生成P1', 'now', choice)).toMatchObject({ choiceRound: 'old', slices: [pack] })
  const portrait = { ...live, orientation: 'portrait' as const }
  expect(narrowPlan(portrait, { ...live, orientation: 'landscape' })).toBeUndefined()
  expect(narrowPlan(portrait, portrait)?.orientation).toBe('portrait')
})

it('intersects a continuation with its earlier exclusions, project, pricing and model', () => {
  const subset = { ...pack, include: [1, 3], exclude: [2] }
  const all = { ...pack, unit: 'episode' as const, include: [] }
  const previous = { ...live, slices: [subset], modelId: 'video-a', resolution: '480p', missing: true,
    batchCeiling: 350, ceiling: 500, episodeCeiling: 400 }
  const next = { ...live, source: 'later', batchCeiling: 900, ceiling: 400 }
  expect(narrowPlan(previous, next)).toEqual({ ...previous, source: 'later', ceiling: 400, slices: [{ ...pack, exclude: [2] }] })
  expect(narrowPlan(previous, { ...live, slices: [all] })?.slices).toEqual([subset])
  expect(narrowPlan({ ...live, slices: [all] }, live)).toEqual(live)
  expect(narrowPlan(previous, { ...live, slices: [{ ...pack, include: [], exclude: [3] }] })?.slices)
    .toEqual([{ ...subset, exclude: [2, 3] }])
  for (const conflict of [{ project: 9 }, { title: 'other' }, { modelId: 'video-b' }, { resolution: '720p' },
    { slices: [{ ...pack, episode: 9 }] }, { slices: [{ ...pack, unit: 'shot' as const }] },
    { slices: [{ ...pack, include: [2] }] }, { slices: [{ ...pack, include: [4] }] },
    { slices: [{ ...pack, include: [], exclude: [1, 3] }] }]) {
    expect(narrowPlan(previous, { ...live, ...conflict })).toBeUndefined()
  }
  expect(narrowPlan(live, next)).toBeUndefined()
})

it('amends only an unambiguous live pack and keeps the old task limits', () => {
  const limited = { ...live, batchCeiling: 220 }
  expect(revisePack(limited, 'P1先别做,换成P3', 'new')).toEqual({ ...limited, source: 'new', slices: [{ ...pack, include: [3] }] })
  expect(revisePack(limited, 'P1先不做,帮我改成只提交第8集P3。', 'new')).toEqual({
    ...limited, source: 'new', slices: [{ ...pack, include: [3] }],
  })
  expect(replacementPack(8, 1, '将P1改成P3')).toBe(3)
  expect(replacementPack(8, 1, 'P2改成P3')).toBeUndefined()
  expect(replacementPack(8, 1, '第8集改成P3')).toBe(3)
  expect(replacementPack(8, 1, '改为本集P2,不做P1')).toBe(2)
  expect(replacementPack(8, 1, '改为本集P2,不做P3')).toBeUndefined()
  expect(replacementPack(8, 1, '能改为本集P2,不做P1吗?')).toBeUndefined()
  for (const outside of ['改成第9集P2', '改成第8集', '先别改', '换成P1和P2', '第9集改成P2,不做P1',
    '改成P1,不做P1', '改成不做P1', '改为P2,不做P1,等我确认', '改为P2,不做P1,上限9元',
    'P1不做,改成只预览P2', '不做P1,改P2', 'P2改动,不做P1', '改成P2不做P1', '改成P2,不做P1,先暂停']) {
    expect(replacementPack(8, 1, outside)).toBeUndefined()
  }
  expect(revisePack(live, '改成P2吗?', 'new')).toBeUndefined()
  for (const stale of [{ ...live, priorRound: 'previous' }, { ...live, slices: [] },
    { ...live, slices: [pack, { ...pack, episode: 9 }] }, { ...live, slices: [{ ...pack, unit: 'ordinal' as const }] },
    { ...live, slices: [{ ...pack, include: [] }] }, { ...live, slices: [{ ...pack, include: [1, 2] }] },
    { ...live, slices: [{ ...pack, exclude: [2] }] }]) {
    expect(revisePack(stale, '改成P2', 'new')).toBeUndefined()
  }
})

it('separates reporting fragments from new instructions without allowing unparsed changes', () => {
  expect(statusAside('不打断你想了解目前的任务进度如何?')).toBe(true)
  expect(statusAside('麻烦告诉我,还要多久?')).toBe(true)
  for (const text of ['我想了解', '不打断你,先停下,进度怎么样?', '等我确认再做,现在进度如何?', '别生成P1,现在进度如何?']) {
    expect(statusAside(text)).toBe(false)
  }
})

it('uses the physical sequence and an independent single-shot proof, not pack numbering', () => {
  expect(physicalShots(undefined)).toEqual([])
  expect(physicalShots('第2镜：转身；Shot #7：回头')).toEqual([2, 7])
  const first = { ...pack, unit: 'position' as const }
  const target = { orderedCards: [41, 42, 40], storyboardId: 41 }
  expect(withinSelection(first, {})).toBe(false)
  expect(withinSelection(first, { ...target, storyboardId: 10 })).toBe(false)
  expect(withinSelection(first, target)).toBe(true)
  expect(withinSelection({ ...first, include: [], exclude: [3] }, target)).toBe(true)
  const shot = { ...pack, unit: 'shot' as const }
  expect(withinSelection(shot, { shotLabel: 1 })).toBe(false)
  expect(withinSelection(shot, { shotLabel: 1, shotProof: 'single' })).toBe(true)
  const card = { scriptId: 91, episodeId: 23, episodeCount: 8, id: 41, storyboardName: 'EP8-P3', sortOrder: 1 }
  const preview = { ...target, episode: 8, scriptId: 91, providerEpisodeId: 23, projectDir: '.', shotMarkers: [1] }
  expect(uniqueShot([], { ...preview, episode: null }, [1])).toBeUndefined()
  expect(uniqueShot([], preview, [1])).toBeUndefined()
  for (const modelConfig of [undefined, '{', '{}', '{"prompt":"unlabeled"}', '{"prompt":"第2镜"}']) {
    expect(uniqueShot([{ ...card, modelConfig }], preview, [1])).toBeUndefined()
  }
  expect(uniqueShot([{ ...card, modelConfig: '{"prompt":"Shot #1"}' }], preview, [1])).toBe(1)
})
