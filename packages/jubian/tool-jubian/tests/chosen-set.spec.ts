import { expect, it, vi } from 'vitest'
import { JubianClient } from '@deepseek-ai/dsh-jubian'
import { boardContext, boardEvidence, boardMention, boardRequest, collectionBoardMatch, collectionMembership, displayInquiry,
  inventoryFactMismatch, nextBoardOrder, qualifiedPackOrder, reconciledOrder, resolveBoard, resolveCollectionMembership,
  reviewedSelection, wholeMenuBoardRequest } from '../src/board-intent.ts'
import { defaultCanvasPlaceholder, existingCardVersion, orderedCards, readUnpositionedEpisodes,
  unpositionedEpisodes } from '../src/ordered-cards.ts'

const first = { id: 84, scriptId: 7, episodeId: 410, episodeCount: 8, sortOrder: 1, storyboardName: 'EP08-P2',
  storyboardMaterialList: [], modelConfig: JSON.stringify({ prompt: 'A courier arrives.' }) }
const second = { ...first, id: 37, sortOrder: 2, storyboardName: 'EP08-P1' }
const other = { ...first, id: 105, episodeId: 511, episodeCount: 9, storyboardName: 'EP09-P1' }
const blank = { ...first, id: 40, storyboardName: '分镜3', sortOrder: 3, prompt: '', scriptUrl: '', modelConfig: '{}' }
const rows = [second, other, first]
const episode = { unit: 'episode', values: [8], negative: false }
const whole = { ...episode, whole: true }
const pack = { unit: 'pack', values: [1], negative: false }
const selected = { source: 'selection', objects: { points: [episode, pack], counts: [] } }
const counted = { points: [whole], counts: [{ unit: 'inventory', value: 2 }] }
const prior = { missing: false, priorRound: 'selection' }
const receipt = ['video-37-original.json']
const instruction = (changes: Record<string, unknown> = {}) => boardEvidence.parse({
  source: 'order', mode: 'execute', terms: { missing: false }, objects: { points: [whole], counts: [] }, ...changes,
})
const membership = instruction({ nonpositionalCollection: true, objects: counted })

it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])('MED-418 rejects an invalid project %s before any page read', async (script) => {
  const fetch = vi.fn(async () => Response.json({ code: 200, data: { rows, total: rows.length } }))
  const client = new JubianClient({ baseUrl: 'https://inventory.invalid', credential: async () => 'offline', fetch })
  await expect(readUnpositionedEpisodes(client, script, 100, 2)).rejects.toThrow('Invalid storyboard project identity')
  expect(fetch).not.toHaveBeenCalled()
  expect(() => unpositionedEpisodes(rows, script)).toThrow('Invalid storyboard project identity')
})

it.each([
  { storyboardName: null }, { modelConfig: {} }, { modelConfig: '{' }, { prompt: 'Keep this shot' },
  { videoSubTaskList: [{ id: 7 }] }, { sortOrder: 0 },
])('MED-418 does not discard a possibly authored row: %j', (change) => {
  const candidate = { ...blank, ...change }
  expect(defaultCanvasPlaceholder(candidate)).toBe(false)
  expect(orderedCards([...rows, candidate], 7, 8, 410, new Set([blank.id]))).toBeUndefined()
  expect(orderedCards([...rows, blank], 7, 8, 410, new Set([blank.id]))).toEqual([84, 37])
})

it('MED-418 refuses duplicate placeholder positions even with distinct provider IDs', () => {
  expect(orderedCards([...rows, blank, { ...blank, id: 41 }], 7, 8, 410, new Set([40, 41]))).toBeUndefined()
})

it.each([
  { sortOrder: null }, { modelConfig: '{}' }, { modelConfig: undefined, prompt: 'Fallback only' },
  { storyboardMaterialList: null }, { sort_order: '2' },
])('MED-418 requires independently versioned cards and consistent position fields: %j', (change) => {
  const target = { ...first, ...change }
  expect(resolveCollectionMembership(membership, 7, [target, second])).toBeUndefined()
  const verified = resolveCollectionMembership(membership, 7, [{ ...first, sort_order: '1' }, second])
  expect(verified).toEqual([{ episode: 8, episodeId: 410, labels: { 84: 'EP08-P2', 37: 'EP08-P1' },
    versions: { 84: existingCardVersion(first), 37: existingCardVersion(second) } }])
  expect(existingCardVersion(first)).toMatch(/^[a-f0-9]{64}$/u)
  expect(existingCardVersion({ ...first, sortOrder: 2 })).not.toBe(existingCardVersion(first))
})

it('MED-418 checks project and task quantities independently and excludes only proven blank rows', () => {
  const inventoryFacts = [{ domain: 'project', count: 3 }, { domain: 'task', count: 2 }]
  const order = instruction({ inventoryFacts })
  expect(inventoryFactMismatch(order, [...rows, blank])).toBe(false)
  expect(resolveBoard(order, 'owner', 7, [...rows, blank])).toMatchObject({
    inventory: [[84, 37]], placeholders: [{ id: 40, episodeId: 410, episodeCount: 8 }],
  })
  expect(nextBoardOrder(order, '请生成第8集P2的视频。', 'next')).toBeUndefined()
  for (const extra of [{ ...blank, prompt: 'New shot' }, { ...blank, episode_id: 511 }, { ...blank, episodeId: null }]) {
    expect(inventoryFactMismatch(order, [...rows, extra])).toBe(true)
    expect(resolveBoard(order, 'owner', 7, [...rows, extra])).toBeUndefined()
  }
  for (const scope of [{ choice: selected }, { partialEpisode: true }, { objects: { points: [pack], counts: [] } }]) {
    expect(inventoryFactMismatch(instruction({ ...scope, inventoryFacts }), rows)).toBe(true)
  }
})

it.each([
  {}, { nonpositionalCollection: true, choice: selected },
  { nonpositionalCollection: true, terms: prior }, { nonpositionalCollection: true, partialEpisode: true },
  { nonpositionalCollection: true, objects: selected.objects },
  { nonpositionalCollection: true, objects: { ...counted, points: [whole, { ...episode, negative: true }] } },
  { nonpositionalCollection: true, inventoryFacts: [{ domain: 'task', count: 3 }] },
])('MED-418 does not infer an unordered collection for a restricted request: %j', (changes) => {
  const tied = [first, second].map(row => ({ ...row, sortOrder: 0 }))
  expect(resolveCollectionMembership(instruction(changes), 7, tied)).toBeUndefined()
  expect(resolveCollectionMembership(instruction({ nonpositionalCollection: true }), 7, tied))
    .toEqual([{ episode: 8, episodeId: 410, labels: { 84: 'EP08-P2', 37: 'EP08-P1' } }])
})

it('MED-418 binds the counted membership to every original ID, version and label', () => {
  const pair = collectionMembership.parse(resolveCollectionMembership(membership, 7, rows))
  const [group] = pair
  if (!group?.versions) throw new Error('Expected versioned membership for the counted episode')
  expect(collectionBoardMatch(membership, 'owner', 7, pair)).toEqual({
    owner: 'owner', collection: pair, inventory: [[37, 84]],
    boundary: { source: 'order', project: 7, missing: false, slices: [{ episode: 8, unit: 'episode', include: [], exclude: [] }] },
  })
  const plain = instruction({ nonpositionalCollection: true })
  expect(collectionBoardMatch(plain, 'owner', 7, pair)).toBeUndefined()
  for (const changed of [
    { episode: 9 }, { versions: undefined }, { labels: { 37: 'EP08-P1' } },
    { versions: { 37: group.versions[37] } }, { versions: { 37: group.versions[37], 105: group.versions[84] } },
    { labels: { '037': 'EP08-P1', 84: 'EP08-P2' } }, { labels: { 37: 'EP08-P1', 84: 'EP08-P1' } },
    { labels: { 37: 'EP08-P1', 84: 'EP09-P2' } }, { labels: { 37: 'EP08-P1', 84: '分镜2' } },
  ]) {
    expect(collectionBoardMatch(membership, 'owner', 7, collectionMembership.parse([{ ...group, ...changed }]))).toBeUndefined()
  }
})

it('MED-418 rejects a missing episode or reused provider identity across unordered collections', () => {
  const order = instruction({ objects: { points: [{ ...whole, values: [8, 9] }], counts: [] }, nonpositionalCollection: true })
  const start = { episode: 8, episodeId: 410, labels: { 84: 'EP08-P2', 37: 'EP08-P1' } }
  const finish = { episode: 9, episodeId: 511, labels: { 105: 'EP09-P1', 111: 'EP09-P2' } }
  const match = (input: unknown[]) => collectionBoardMatch(order, 'owner', 7, collectionMembership.parse(input))
  expect(match([start, finish])?.inventory).toEqual([[37, 84], [105, 111]])
  for (const invalid of [[start], [finish, start], [start, { ...finish, episodeId: 410 }],
    [start, { ...finish, labels: { 37: 'EP09-P1', 111: 'EP09-P2' } }]]) expect(match(invalid)).toBeUndefined()
})

it('MED-418 does not silently intersect an explicit expansion with an earlier selection', () => {
  const choose = (values: number[]) => resolveBoard(instruction({ choice: selected,
    objects: { points: [episode, { ...pack, values }], counts: [] } }), 'owner', 7, rows)
  expect(choose([1])?.boundary.slices).toEqual([{ episode: 8, unit: 'ordinal', include: [2], exclude: [] }])
  expect(choose([1, 2])).toBeUndefined()
  expect(choose([2])).toBeUndefined()
  const exclude = (unit: string) => resolveBoard(instruction({ objects: {
    points: [{ ...whole, values: [9] }, { unit, values: [1], negative: true }], counts: [],
  } }), 'owner', 7, rows)
  expect(exclude('ordinal')?.boundary.slices).toEqual([{ episode: 9, unit: 'ordinal', include: [], exclude: [1] }])
  expect(exclude('position')).toBeUndefined()
})

it('MED-418 distinguishes a quoted subset from an entire displayed group by the number of review paths', () => {
  const choice = { source: 'selection', inquiry: 'quote', objects: { points: [whole], counts: [] } }
  const review = (paths: string[]) => resolveBoard(instruction({
    choice, terms: prior, objects: selected.objects, reviewPaths: paths,
  }), 'owner', 7, rows)
  expect(review(receipt)?.receiptCards).toEqual([37])
  expect(review([...receipt, 'video-84-original.json'])?.receiptCards).toEqual([84, 37])
  for (const binding of [{}, { choice }, { choice, terms: { ...prior, priorRound: 'old' } }]) {
    expect(resolveBoard(instruction({ ...binding, priceLink: null }), 'owner', 7, rows)).toBeUndefined()
  }
  expect(resolveBoard(instruction({ terms: prior, reviewPaths: receipt, objects: {
    points: [episode, { unit: 'shot', values: [1], negative: false }], counts: [],
  } }), 'owner', 7, rows)).toBeUndefined()
})

it('MED-418 validates every displayed off-episode row without importing it into the order', () => {
  const order = instruction({ terms: prior, directPreviewGroup: true,
    reviewPaths: [...receipt, 'video-84-original.json', 'video-105-original.json'] })
  expect(resolveBoard(order, 'owner', 7, rows)).toMatchObject({ receiptCards: [84, 37], receiptEpisodes: [8],
    otherReviews: [{ id: 105, episodeId: 511, episodeCount: 9, title: 'EP09-P1' }] })
  for (const change of [{ storyboard_id: 99 }, { storyboardName: '分镜1', modelConfig: '{}', prompt: '', scriptUrl: '' },
    { storyboardName: null }, { storyboardName: '分镜1' }]) {
    expect(resolveBoard(order, 'owner', 7, [first, second, { ...other, ...change }])).toBeUndefined()
  }
})

it.each(['第8集第1张,具体是P2,请生成视频', '第8集第1张,也就是P2,做成视频', '第8集第1张(P2),做成视频'])(
  'MED-418 binds spoken and written pack aliases to the actual first row: %s', (text) => {
    const order = boardEvidence.parse(reconciledOrder(text, text, 'order', null))
    expect(order.objects.points[1]).toMatchObject({ unit: 'ordinal', values: [1], labels: [2] })
    const match = resolveBoard(order, 'owner', 7, rows)
    expect(match?.inventory).toEqual([[84, 37]])
    expect(match?.boundary.slices).toEqual([{ episode: 8, unit: 'ordinal', include: [1], exclude: [] }])
    expect(resolveBoard(order, 'owner', 7, [{ ...first, sortOrder: 2 }, { ...second, sortOrder: 1 }])).toBeUndefined()
  })

it.each(['给第8集只生成中间0包(P1)的视频', '给第8集只生成中间2包(P1、P2)的视频(夜景)',
  '第8集第1张(P2' + '的分镜说明'.repeat(420) + '),请做成视频'])(
  'MED-418 rejects an invalid or oversized position annotation %#', (text) => {
    expect(reconciledOrder(text, text, 'order', null)).toBe(false)
  })

it('MED-418 requires both episode and pack before applying a singular restatement', () => {
  const reconcile = (text: string) => reconciledOrder(text, text, 'order', null)
  expect(reconcile('请生成第8集第1包视频,仅做这1包')).toMatchObject({ objects: selected.objects })
  expect(reconcile('生成视频,仅做这1包')).toBeUndefined()
  expect(reconcile('提交P1拍成视频,仅做这1包')).toBeUndefined()
  const request = '第8集(EP08-P1)生成视频,这个包'
  expect(qualifiedPackOrder(request, 'order')).toEqual(instruction({ objects: selected.objects }))
  expect(qualifiedPackOrder(request + ',预算2元', 'order')).toMatchObject({
    terms: { missing: false, batchCeiling: 200 }, objects: selected.objects,
  })
  expect(qualifiedPackOrder(request + ',预算0.01元', 'order')).toMatchObject({ terms: { batchCeiling: 1 } })
  for (const limit of ['预算0元', '预算2.001元', '预算0.80元,这个包预算1元']) {
    expect(qualifiedPackOrder(request + ',' + limit, 'order')).toBeUndefined()
  }
})

it('MED-418 distinguishes an already viewed selection from review work yet to be done', () => {
  expect(reviewedSelection('按刚才看过的那张生成', true)).toBe(true)
  expect(reviewedSelection('按刚才看过的那张生成', false)).toBe(false)
  for (const text of ['我看过了', '刚才这2张我看过了', '刚才看过的2张我再检查一下', '先看价格']) {
    expect(reviewedSelection(text, true)).toBe(false)
  }
})

it('MED-418 keeps a counted display request read-only and tied to an earlier preview', () => {
  const text = '给我看看第8集这2张'
  const display = boardEvidence.parse(displayInquiry(text, 'review', true, false))
  expect(display).toEqual({ source: 'review', mode: 'select', inquiry: 'preview', mention: true,
    terms: { missing: false, priorRound: 'review' }, objects: { points: [episode], counts: [{ unit: 'selected', value: 2 }] } })
  expect(resolveBoard(display, 'owner', 7, rows)).toBeUndefined()
  expect(displayInquiry(text, 'review', false, false)).toBeUndefined()
  expect(displayInquiry('展示预览', 'review', true, false)).toBe(true)
  for (const request of ['看看第8集', '第8集的这2张', '看看第8集P1', '看看第8集这2集', '展示这2张预览',
    '展示P1预览', '看看第8集现有2张', '展示第8 9集预览']) {
    expect(displayInquiry(request, 'review', true, false), request).toBeUndefined()
  }
})

it('MED-418 keeps review cardinality on the selection instead of widening a later single pack', () => {
  const choice = boardEvidence.parse(boardMention('我选第8集P1和P2', 'selection', { round: null }))
  const follow = (text: string) => boardEvidence.parse(boardRequest(text, 'order', {
    round: 'selection', board: choice, review: true,
  }))
  const approved = follow('这2张预览我看过了,第8集P1生成视频')
  expect(approved.choice?.objects.counts).toEqual([{ unit: 'selected', value: 2 }])
  expect(approved.objects).toEqual(selected.objects)
  expect(resolveBoard(approved, 'owner', 7, rows)?.boundary.slices)
    .toEqual([{ episode: 8, unit: 'ordinal', include: [2], exclude: [] }])
  expect(resolveBoard(follow('这3张预览我看过了,第8集P1生成视频'), 'owner', 7, rows)).toBeUndefined()
  const unpriced = follow('这次报价没问题,立即生成视频')
  expect(unpriced.priceLink).toBeNull()
  expect(unpriced.terms.priorRound).toBe('selection')
})

it('MED-418 only uses the chosen menu model for a complete production request', () => {
  const menu = { modelId: 'happywan', resolution: '480p', label: boardContext.modelLabel,
    reference: { seq: 10, read: boardContext.menuModelReference, style: (part: string) => boardContext.retainedStyle.test(part) } }
  const work = '按选好的模型开拍第8集全部分镜'
  expect(wholeMenuBoardRequest(work, 'order', menu)).toMatchObject({ completeInput: true,
    terms: { modelId: 'happywan', menuReferenceSeq: 10 }, objects: { points: [whole], counts: [] } })
  for (const suffix of ['的预览', '的宣传海报']) expect(wholeMenuBoardRequest(work + suffix, 'order', menu)).toBeUndefined()
})

it('MED-418 checks the exact single-episode start and does not generalize one authored inventory', () => {
  const parse = (text: string) => boardRequest(text, 'order', { round: null })
  const single = boardEvidence.parse(parse('第8集起,制作1集视频'))
  expect(single).toMatchObject({ completeRange: true, objects: { points: [whole], counts: [{ unit: 'episode', value: 1 }] } })
  expect(resolveBoard(single, 'owner', 7, rows)?.inventory).toEqual([[84, 37]])
  const existing = '第8集全部已建的分镜生成视频'
  expect(parse(existing)).toMatchObject({ completeInput: true, inventoryInput: true, terms: { missing: true } })
  expect(parse(existing + ',生成第9集视频')).toBeUndefined()
  expect(parse(existing + ',第8集P1不做')).toBeUndefined()
})
