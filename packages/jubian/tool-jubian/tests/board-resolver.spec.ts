import { expect, it, vi } from 'vitest'
import * as Inventory from '../src/ordered-cards.ts'
import { namedVideoPack } from '../src/native.ts'
import { assignedOrder, boardContext, boardEvidence, boardMention, boardRequest, nextBoardOrder, reconciledOrder, reduceBatch,
  protectedEpisodeOrder, resolveBoard, resolveCollectionMembership, splitAssignments, wholeMenuBoardRequest } from '../src/board-intent.ts'
import { preparedSelection } from '../src/operator-boundary.ts'

type Request = ReturnType<typeof boardEvidence.parse>
type Point = Request['objects']['points'][number]
const card = (episode: number, pack: number, order: number) => ({
  id: episode * 100 + pack, scriptId: 15, episodeId: 500 + episode, episodeCount: episode,
  sortOrder: order, storyboardName: `EP${episode}-P${pack}`,
})
const rows = [card(8, 3, 1), card(8, 1, 2), card(8, 2, 3), card(12, 1, 1)]
const point = (unit: Point['unit'], ...values: number[]): Point => ({ unit, values, negative: false })
const episode = point('episode', 8)
const pack = point('pack', 1)
const center = point('position', 2)
const several = point('episode', 8, 12)
const request = (...points: Point[]): Request => boardEvidence.parse({
  source: 'now', mode: 'execute', terms: { missing: false }, objects: { points, counts: [] },
})
const resolve = (evidence: Request, inventory = rows) => resolveBoard(evidence, 'owner', 15, inventory)

it('binds the explicitly filmed whole storyboard collection to the verified menu round', () => {
  const menu = { modelId: 'happywan', resolution: '480p', label: boardContext.modelLabel,
    reference: { seq: 10, read: boardContext.menuModelReference, style: (clause: string) => boardContext.retainedStyle.test(clause) } }
  const order = wholeMenuBoardRequest('老样子,按选好的模型开拍第8集全部分镜', 'now', menu)
  expect(order).toMatchObject({ completeInput: true, mode: 'execute', terms: { selectedModel: true, modelId: 'happywan',
    resolution: '480p', menuReferenceSeq: 10 }, objects: { points: [{ unit: 'episode', values: [8], whole: true }] } })
  expect(resolve(order!)?.inventory).toEqual([[803, 801, 802]])
  expect(resolve(order!)?.completeInput).toBe(true)
  expect(wholeMenuBoardRequest('按选好的模型开拍第8集全部分镜', 'now', undefined)).toBeUndefined()
  for (const instruction of ['第8集全部分镜', '制作第8集全部分镜', '生成第8集全部分镜', '先写第8集全部分镜',
    '第8集全部分镜开拍吗?', '先看第8集全部分镜', '第8集全部分镜不拍', '开拍第8集全部分镜中的第1包',
    '开拍第8集全部分镜,先报价再定', '开拍第8集全部分镜,第12集暂缓', '开拍第8集和第12集全部分镜',
    '开拍第8集全部分镜,换模型', '开拍第8集全部分镜,拍完再决定是否生成']) {
    expect(wholeMenuBoardRequest('按选好的模型' + instruction, 'now', menu), instruction).toBeUndefined()
  }
})

it('binds labels to current ordinals, without assuming the provider page is sorted', () => {
  const reversed = rows.toReversed()
  expect(reversed.map(row => namedVideoPack(row.storyboardName).pack)).toEqual([1, 2, 1, 3])
  const read = (...points: Point[]) => resolve(request(...points), reversed)?.boundary.slices[0]?.include
  expect(read(pack, episode)).toEqual([2])
  expect(read(episode, center, pack)).toEqual([2])
  expect(read(episode, point('position', 1, 3))).toEqual([1, 3])
  expect(read(episode, point('ordinal', 1), { ...pack, additive: true })).toEqual([1, 2])
  const firstTwo: Point = { ...point('ordinal', 2), edge: 'head' }
  expect(read(episode, firstTwo, point('pack', 1, 3))).toEqual([1, 2])
  expect(read(episode, firstTwo, point('pack', 1, 2))).toBeUndefined()
  expect(read(episode, center, point('pack', 2))).toBeUndefined()
  expect(read(episode, { ...center, labels: [1, 2] })).toBeUndefined()
  expect(read(episode, { ...firstTwo, values: [4] })).toBeUndefined()
  expect(read(episode, { ...firstTwo, values: [1, 2] })).toBeUndefined()
  expect(read(episode, point('pack', 5))).toBeUndefined()
  expect(read(episode, point('ordinal', 9))).toBeUndefined()
  expect(read(episode, { ...pack, additive: true }, center)).toBeUndefined()
  expect(read(episode, { ...pack, additive: true }, { ...center, additive: true })).toBeUndefined()
  expect(read(episode, center, pack, { ...point('ordinal', 3), additive: true })).toBeUndefined()
})

it('rejects conflicting assignments and incomplete inventory before signing a subset', () => {
  const held = { ...episode, negative: true }
  for (const points of [[pack], [pack, held], [pack, episode, several], [pack, several], [held, pack],
    [several, pack], [episode, held], [episode, { ...pack, negative: true }]]) {
    expect(resolve(request(...points)), JSON.stringify(points)).toBeUndefined()
  }
  expect(resolve({ ...request(episode), mode: 'select' })).toBeUndefined()
  expect(resolve({ ...request(episode), terms: { missing: false, project: 23 } })).toBeUndefined()
  for (const count of [0, -1, 1.5]) {
    expect(resolve(request(episode), [{ ...card(8, 1, 1), episodeCount: count }])).toBeUndefined()
  }
  expect(resolveBoard(request(episode), 'owner', 15, [{ id: 1 }])).toBeUndefined()
  const generic = [{ ...card(8, 3, 1), storyboardName: '分镜1' }]
  expect(resolve(request(episode), generic)?.inventory).toEqual([[803]])
  expect(resolve(request(episode, pack), generic)).toBeUndefined()
})

it('keeps physical shot labels distinct from pack numbering and positional requests', () => {
  const shots = point('shot', 4, 8)
  const order = request(episode, shots)
  expect(resolve(order)?.boundary.slices).toEqual([{ episode: 8, unit: 'shot', include: [4, 8], exclude: [] }])
  expect(resolve(request(episode, shots, pack))).toBeUndefined()
  expect(resolve(request(episode, shots, { ...point('shot', 3), negative: true }))).toBeUndefined()
  expect(resolve({ ...order, partialEpisode: true })).toBeUndefined()
  expect(resolve({ ...order, choice: { source: 'old', objects: request(episode).objects } })).toBeUndefined()
  order.objects.counts.push({ unit: 'each', value: 2 })
  expect(resolve(order)).toBeUndefined()
})

it('checks each count against its own set rather than treating a count as a card number', () => {
  const order = request({ ...several, each: true }, pack)
  order.objects.counts.push({ unit: 'each', value: 1 })
  expect(resolve(order)?.boundary.slices.map(row => row.include)).toEqual([[2], [1]])
  order.objects.counts = [{ unit: 'each', value: 2 }]
  expect(resolve(order)).toBeUndefined()
  const next = request()
  next.choice = { source: 'first', objects: request(several).objects }
  next.objects.counts = [{ unit: 'antecedent', value: 2 }]
  expect(resolve(next)?.boundary.choiceRound).toBe('first')
  next.objects.counts = [{ unit: 'antecedent', value: 4 }]
  expect(resolve(next)).toBeUndefined()
})

it('cannot turn an ambiguous selection or another episode into a partial replacement', () => {
  const original = request(several)
  original.mode = 'select'
  original.inquiry = 'quote'
  const next = request(episode)
  expect(reduceBatch(next, 'now', original)).toBe(true)
  expect(next.terms).toMatchObject({ choiceRound: 'now', priorRound: 'now' })
  expect(reduceBatch(request(episode), 'stale', original)).toBe(false)
  expect(reduceBatch(request(point('episode', 10)), 'now', original)).toBe(false)
  expect(reduceBatch(request(episode), 'now', undefined, preparedSelection('先选第8、12集', 'now'))).toBe(true)
  original.objects.points.push(pack)
  expect(reduceBatch(request(episode), 'now', original)).toBe(false)
})

it('preserves prior spending and rejects excluded, stale or incompatible follow-ups', () => {
  const order = request(episode)
  order.terms = { project: 15, batchCeiling: 1200, missing: true }
  const advance = (text: string) => nextBoardOrder(order, text, 'next')
  expect(advance('查看进度')).toBeUndefined()
  expect(advance('生成第9集P2')).toBeUndefined()
  expect(advance('项目16,生成第8集P2')).toBeUndefined()
  expect(advance('生成第8集P2,本批不超过20元')).toMatchObject({
    spendingRound: 'now', terms: { missing: true, batchCeiling: 1200, project: 15, choiceRound: 'now' },
  })
  order.spendingRound = 'initial'
  expect(advance('生成第8集P2')?.spendingRound).toBe('initial')
  const capped = request(episode)
  capped.terms.ceiling = 1900
  expect(nextBoardOrder(capped, '生成第8集P1', 'new')).toMatchObject({ terms: { ceiling: 1900 } })
  expect(nextBoardOrder(capped, '生成第8集P1', 'new')?.spendingRound).toBeUndefined()
  order.objects.points.push({ ...pack, negative: true })
  expect(advance('生成第8集P2')).toBeUndefined()
})

const parse = (input: string) => boardRequest(input, 'current', { round: 'old' })

it.each([
  ['剪辑我来;第2集 视频你接手。', 'episode', undefined],
  ['按现有卡给我出视频。第2集我来审核', 'episode', undefined],
  ['第2集第1包!请把这包的文字分镜制成动态影像', 'pack', undefined],
  ['第2集视频你接手,上限5元,剪辑我来', 'episode', 500],
] as const)('keeps the prepared scope and costs across role clauses: %s', (input, unit, ceiling) => {
  const order = protectedEpisodeOrder(input, 'current', 'initial', true, true, 'prepared')?.order
  expect(order?.mode).toBe('execute')
  expect(order?.terms.priorRound).toBe('prepared')
  expect(order?.terms.ceiling).toBe(ceiling)
  expect(order?.objects.points[0]?.values).toEqual([2])
  expect(order?.objects.points.at(-1)?.unit).toBe(unit)
})

it('verifies tied handover cards by full episode membership without inferring positions', () => {
  const inventory = [2, 3].flatMap(number => [2, 1].map(label => ({ ...card(number, label, 0), prompt: 'shot' })))
  const plan = (text: string) => protectedEpisodeOrder(text, 'current', 'initial', true, true)?.order
  const work = '这部剧第2到3集,按交接文档接着出视频'
  const keep = ',原分镜卡都建好了,不用再建'
  const order = plan(work + keep)
  expect(order).toBeDefined()
  if (!order) return
  const groups = resolveCollectionMembership(order, 15, inventory)
  expect(plan(work + ',原分镜卡都建好了,不要重复建')?.objects).toEqual(order.objects)
  for (const input of [work, work + ',原分镜卡都建好了']) {
    expect(boardRequest(input, 'current', { round: null })?.nonpositionalCollection).toBe(true)
  }
  expect(groups?.map(group => Object.keys(group.labels))).toEqual([['201', '202'], ['301', '302']])
  expect(resolveCollectionMembership(order, 15, inventory.slice(1))).toBeUndefined()
  expect(resolveCollectionMembership(order, 15, inventory.map(row => ({ ...row, storyboardName: `EP${row.episodeCount}-P1` }))))
    .toBeUndefined()
  for (const command of ['第2集生成最后一包视频', '只生成第2集第1包视频', work + ',先暂停', work + ',视频交给同事做',
    work + ',费用上限1元', work + ',先等我审核', work + ',只生成第一张']) {
    expect(plan(command + keep)?.nonpositionalCollection).not.toBe(true)
  }
})

it('binds an omitted rebuild object only to the adjacent existing storyboard inventory', () => {
  const request = '这部剧第2到4集,按交接文档接着出视频'
  const existing = '原分镜卡都建好了'
  const resolve = (text: string) => protectedEpisodeOrder(text, 'current', 'initial', true, true)?.order
  expect(resolve(request + ';' + existing + ',不用再建')?.objects.points[0]?.values).toEqual([2, 3, 4])
  expect(resolve(existing + ';不用再建。请生成第 2 集视频。')?.objects.points[0]?.values).toEqual([2])
  for (const tail of ['不用再建', '视频都建好了,不用再建', existing + ',不用再建视频', existing + ',不用再建,先不要生成']) {
    expect(resolve(request + ',' + tail)?.mode).not.toBe('execute')
  }
})

it.each(['第2集视频你接手,剪辑我来,先让我看完再做', '第2集我来审核,按现有卡等我确认后出视频',
  '第2集第1包,把另一包的分镜制成视频', '第2集视频我接手,剪辑你来', '第2集视频你接手,剪辑我来,先做第3集',
])('preserves unresolved conditions and ownership: %s', (input) => {
  expect(protectedEpisodeOrder(input, 'current', 'initial', true, true, 'prepared')?.order?.mode).not.toBe('execute')
})

it('checks shorthand against the native text and brackets against the actual physical order', () => {
  const paired = '生成12的1包和15的2包视频'
  const verify = (text: string, raw = text) => reconciledOrder(text, raw, 'now', 'old')
  const order = verify(paired)
  expect(order && order.objects.points).toEqual([point('episode', 12), pack, point('episode', 15), point('pack', 2)])
  expect(verify(paired, '生成十二的1包和十五的2包视频')).toBe(false)
  expect(verify('生成12的1包视频,跳过15的2包')).toBe(false)
  expect(verify('生成第8集第1张(P3)共1张(P1)')).toBe(false)
  const ends = verify('生成第8集首张[P3]和末张[P2]')
  expect(ends && resolve(ends)?.boundary.slices[0]?.include).toEqual([1, 3])
  const incorrect = verify('生成第8集首张(P2)')
  expect(incorrect && resolve(incorrect)).toBeUndefined()
  for (const text of ['12的1包和15的2包', '生成12的1包与12的3包视频', '生成12的1包和15的2包视频,另加3包',
    '先预览12的1包与15的2包视频', '按原预览生成12的2包与15的1包视频', '生成12的1包视频,15的2包只询价',
    '生成第8集首张(P3)和第3张', '只看第8集第2张(P1)', '生成第8集中间0张(P1)', '生成第8集中间501张(P1)',
    '生成第8集中间2张(P1,P2)和首张(P3)', '生成第8集P1(P2)和第12集P1(P1)', '生成第8和12集首张(P3)',
    '生成第8集首张(P3),另加(EP09-P3)', '生成第8集首张(EP12-P3)', '生成第8集首张(P3)' + ' '.repeat(2048)]) {
    expect(verify(text), text).toBe(false)
  }
})

it('keeps list quantities separate from endpoints, per-episode counts, and incomplete selections', () => {
  expect(parse('生成8和12两集')?.objects.points).toEqual([{ ...several, whole: true }])
  expect(parse('生成第8集首尾2张')?.objects.counts).toEqual([{ unit: 'selected', value: 2 }])
  expect(parse('生成第8和12集各首尾2包')?.objects.counts).toEqual([{ unit: 'each', value: 2 }])
  expect(parse('生成第8、12集,2集合计')?.objects.counts).toEqual([{ unit: 'episode', value: 2 }])
  expect(parse('生成第8集首张和P1')?.objects.points.at(-1)).toEqual({ ...pack, additive: true })
  expect(parse('生成第8集,连续做到第10集')?.objects.points[0]?.values).toEqual([8, 9, 10])
  expect(parse('生成第8至10集,中间1集交给同事')?.objects.points[0]?.values).toEqual([8, 10])
  expect(parse('生成第8集,所有包都算')?.objects.points).toEqual([{ ...episode, whole: true }])
  expect(parse('只这2集,第8和12集')).toMatchObject({ mode: 'select', objects: { counts: [{ unit: 'episode', value: 2 }] } })
  expect(parse('只这2张,第8集P1和P2')).toMatchObject({ mode: 'select', objects: { counts: [{ unit: 'selected', value: 2 }] } })
  for (const text of ['生成8和12三集', '生成8和8两集', '生成第8集,每集2集', '生成第8集P2,所有卡都算',
    '所有卡都算,生成第8集', '第8集,所有卡都算', '生成第8集,共0张算上', '生成第8集,首尾算上', '只这0集,第8集',
    '生成第8到11集,中间1集交给同事', '生成第8集,一直做到第7集', '生成第8集,接着跑到第512集']) {
    expect(parse(text), text).toBeUndefined()
  }
})

it('applies exclusions only with one unambiguous owner, episode and child set', () => {
  const split = { active: '生成第8集P1', connected: false, held: [[point('pack', 2)]], remaining: false }
  const bind = (changes: Partial<Parameters<typeof assignedOrder>[0]>) => assignedOrder({ ...split, ...changes }, 'owner', 'prior')
  expect(bind({ owned: [12] })).toBeUndefined()
  expect(bind({ active: '生成第8和12集' })).toBeUndefined()
  expect(bind({ held: [[]] })).toBeUndefined()
  expect(bind({ held: [[{ ...pack, negative: true }]] })).toBeUndefined()
  expect(bind({ held: [[several, pack]] })).toBeUndefined()
  expect(bind({ held: [[pack, episode]] })).toBeUndefined()
  expect(bind({ held: [[episode, pack, several]] })).toBeUndefined()
  expect(bind({ held: [[point('pack', 2), episode]] })).toBeUndefined()
  expect(bind({ owned: [8] })?.objects.points.at(-1)).toEqual({ ...point('pack', 2), negative: true })
  expect(splitAssignments('我负责第8集,第12集交同事,我这份出片?')?.connected).toBe(true)
  expect(splitAssignments('我负责第8集第12集只做我的份')?.connected).toBe(true)
  expect(splitAssignments('8归我,我这份直接出片')?.connected).toBe(true)
  expect(splitAssignments('我负责的集,帮忙做视频')).toBeUndefined()
})

it('never treats a read-only episode, a correction or a hold as permission for both objects', () => {
  for (const text of ['第8集只查报价,生成第12集', '第8集先看预览,生成第12集']) {
    const result = parse(text)
    expect(result?.objects.points).toEqual([{ ...episode, negative: true }, { ...point('episode', 12), whole: true }])
    expect(result && resolve(result)?.boundary.slices.map(slice => slice.episode)).toEqual([12])
  }
  expect(parse('生成第8集P1,改成P2直接生成')?.objects.points).toEqual([episode, point('pack', 2)])
  expect(parse('生成第8集,第12集放下,不做它')?.objects.points).toEqual([{ ...episode, whole: true }, { ...point('episode', 12), negative: true }])
  expect(parse('生成第8集,模型不变')?.terms.selectedModel).toBe(true)
  expect(parse('生成第8集,按现有预览')?.terms.priorRound).toBe('old')
  expect(parse('第8集提交没有生成的包')?.terms.missing).toBe(true)
  for (const text of ['生成第8、12集,改成P2生成', '第8集只看预览,立即生成', '生成第8集,等我回复',
    '生成第8集,第8集改成第9集生成', '生成第8集,改成第12集提交,改成第13集提交', '第8集的生成和配音,上限20元']) {
    expect(parse(text), text).toBeUndefined()
  }
})

it('requires the same read-only subject when checking a price or a reference to a preview', () => {
  const earlier = { round: 'old', prepared: preparedSelection('先选第8集P1', 'old') }
  const mention = (input: string) => boardMention(input, 'current', earlier)
  expect(mention('先报价')).toMatchObject({ mode: 'select', inquiry: 'quote', objects: { points: [episode, pack] },
    terms: { priorRound: 'current', choiceRound: 'old' } })
  expect(mention('第8集先预览,第12集报价')).toBe('conflict')
  expect(mention('先看第8集预览,核实第12集')).toBe('conflict')
  expect(mention('第8集归我?')).toBeUndefined()
  expect(mention('第8集,第8集暂不提交')).toBeUndefined()
  const quote = boardEvidence.parse(mention('先核第8集P1的价格'))
  const approved = boardRequest('刚才的那张,报价我已接受,开始生成', 'next', { round: 'current', board: quote })
  expect(approved?.terms.priorRound).toBe('current')
  expect(approved && resolve(approved)?.boundary.slices).toMatchObject([{ episode: 8, include: [2] }])
  expect(boardRequest('报价我已接受,开始生成', 'next', { round: 'later', board: quote })).toBeUndefined()
  const preview = boardEvidence.parse(mention('先预览第8集P1'))
  const refer = (text: string) => boardRequest(text, 'next', { round: 'current', board: preview })
  for (const text of ['给这个出片', '刚才的预览提交生成', '刚刚我准备好的这张,直接生成视频',
    '把刚才选定的提交生成', '预览我看过了,把它做成视频']) {
    const order = refer(text)
    expect(order?.choice?.objects.points, text).toEqual([episode, pack])
    expect(order && resolve(order)?.boundary.slices, text).toMatchObject([{ episode: 8, include: [2] }])
    expect(order?.terms.priorRound).toBe('current')
  }
  for (const text of ['把前面的2个预览送去生成视频', '把前面的这2个预览送去生成视频', '把刚才选定的2集提交生成']) {
    const extra = refer(text)
    expect(extra?.objects.counts).toMatchObject([{ value: 2 }])
    expect(extra && resolve(extra)).toBeUndefined()
  }
})

it('reconciles declared totals and a delegated middle against real inventory', () => {
  const endpoints = parse('生成第8到10集,中间那集归同事')
  expect(endpoints?.objects.points).toEqual([{ ...point('episode', 8, 10), whole: true }])
  const inventory = [card(8, 1, 1), card(9, 1, 1), card(10, 1, 1)]
  expect(endpoints && resolve(endpoints, inventory)?.boundary.slices.map(row => row.episode)).toEqual([8, 10])
  expect(parse('第8到10集,中间那集留给同事,生成首尾2集')?.objects.points[0]?.values).toEqual([8, 10])
  expect(parse('生成第8集,首尾包都算在内')).toBeUndefined()
  expect(parse('生成第8集首尾包')?.objects.counts).toEqual([])
  const whole = parse('生成第8集,3张全算')
  expect(whole?.objects.counts).toEqual([{ unit: 'selected', value: 3 }])
  expect(whole && resolve(whole)?.boundary.slices[0]?.include).toHaveLength(3)
  expect(whole && resolve(whole, inventory)).toBeUndefined()
  expect(parse('生成第8集和第12集,2个整集都算')?.objects.counts).toEqual([{ unit: 'episode', value: 2 }])
  expect(parse('现在生成第8集,马上执行')?.objects.points).toEqual([{ ...episode, whole: true }])
  expect(parse('第8集提交尚未生成的分镜')?.terms.missing).toBe(true)
  for (const text of ['生成第8到11集,中间那集归同事', '生成第8和12集,中间那集归我', '第8集,只做首尾2集',
    '第8到10集,只预览首尾2集', '生成第8到10集,首尾2集先不发', '先看预览,报价,第8集',
    '仅生成8集的成片,另加第12集', '生成第8集,包含配乐和高清', '第8集生成记录', '第8集第1包生成失败']) {
    expect(parse(text), text).toBeUndefined()
  }
})

it('ties a budget-only range to the exact number of requested episodes', () => {
  const priced = parse('第8至12集视频和配音,总预算不超过120元,这5集全部生成视频')
  expect(priced?.terms.ceiling).toBe(12000)
  expect(priced?.objects.points[0]?.values).toEqual([8, 9, 10, 11, 12])
  expect(priced && resolve(priced)?.boundary.slices.map(row => row.episode)).toEqual([8, 12])
  const short = parse('第8至12集视频和配音,总预算不超过120元,这3集全部生成视频')
  expect(short && resolve(short)).toBeUndefined()
  for (const input of ['第8集视频和配乐,直接生成这1集', '生成第8集,第8集视频和配乐,总费用不超过30元',
    '第8集视频和配乐,总费用不超过30元', '第8集视频和配乐,总费用不超过30元,生成视频',
    '第8集视频和配乐,总费用不超过30元,这3张全部生成视频', '生成第8集,核对原单']) {
    expect(parse(input), input).toBeUndefined()
  }
})

it('keeps fill-only work and prior quotes constrained when a speech fragment changes order', () => {
  for (const input of ['第8集提交未完成的', '第8集,补齐未完成的,现在生成视频']) {
    expect(parse(input)?.terms.missing).toBe(true)
  }
  expect(parse('只生成第8集未生成的分镜')).toBeUndefined()
  expect(parse('生成第8集未生成的分镜,总费用不超过8元')?.terms).toMatchObject({ missing: true, ceiling: 800, priorRound: 'old' })
  expect(parse('生成第8集未生成的分镜,每集预算不超过8元')?.terms.episodeCeiling).toBe(800)
  const work = '按之前约定好的继续完成8至12集,复用原单,HappyWan480p'
  expect(parse(work)).toBeUndefined()
  expect(parse(work + ',总预算不超过120元')?.terms).toMatchObject({ missing: true, ceiling: 12000 })
  expect(parse(work + ',每集预算不超过8元')?.terms.episodeCeiling).toBe(800)
  expect(parse('先生成第8集,改成只生成第12集,后面都暂停')).toBeUndefined()
})

it('starts a fresh whole episode without reusing the previous storyboard inventory scope', () => {
  const first = parse('第8集现有分镜全部做成视频')
  if (!first) throw new Error('Missing inventory order')
  const independent = '生成第12集的全部视频'
  expect(nextBoardOrder(first, independent, 'next')).toMatchObject({
    source: 'next', objects: { points: [{ ...point('episode', 12), whole: true }] }, terms: { missing: false },
  })
  expect(nextBoardOrder(first, independent, 'next')?.terms.choiceRound).toBeUndefined()
  expect(nextBoardOrder(first, '第12集的分镜都做成视频', 'next')?.inventoryInput).toBe(true)
  expect(nextBoardOrder(first, '生成第12集P1', 'next')).toBeUndefined()
  expect(nextBoardOrder(first, '生成第12和13集视频', 'next')).toBeUndefined()
  expect(nextBoardOrder(first, '只看第12集预览', 'next')).toBeUndefined()
  const constrained: Request[] = [
    { ...first, inventoryInput: undefined },
    { ...first, terms: { missing: true, batchCeiling: 500 } },
    { ...first, terms: { missing: true, project: 15 } },
    { ...first, choice: { source: 'old', objects: first.objects } },
    { ...first, partialEpisode: true },
    { ...first, objects: { ...first.objects, counts: [{ unit: 'selected', value: 3 }] } },
    { ...first, objects: { ...first.objects, points: [{ ...episode, whole: true }, pack] } },
    { ...first, objects: { ...first.objects, points: [episode] } },
    { ...first, objects: { ...first.objects, points: [{ ...point('episode', 8, 10), whole: true }] } },
    { ...first, objects: { ...first.objects, points: [episode, { ...point('episode', 9), negative: true }] } },
    { ...first, objects: { ...first.objects, points: [pack] } },
  ]
  for (const previous of constrained) expect(nextBoardOrder(previous, independent, 'next')).toBeUndefined()
  const strict = { ...first, inventoryInput: undefined }
  const same = nextBoardOrder(strict, '第8集的分镜都做成视频', 'next')
  expect(same?.terms.missing).toBe(true)
  expect(same?.inventoryInput).toBeUndefined()
})

it('treats the result of a missing-shot predicate as an input qualifier and keeps the fill action strict', () => {
  for (const input of ['第8集只补还没有生成视频的分镜', '第8集仅补尚未生成正片的卡片', '第8集只补还没生成的分镜视频']) {
    const result = parse(input)
    expect(result, input).toMatchObject({ terms: { missing: true }, objects: { points: [{ ...episode, whole: true }] } })
    expect(result?.inventoryInput).toBeUndefined()
  }
  expect(boardContext.collect(['第8集只补还没生成的成片'])[0]?.missing).toBe(true)
  for (const input of ['如果第8集只补还没有生成视频的分镜', '第8集不要补还没有生成视频的分镜',
    '第8集只补还没有生成视频的分镜之前先让我确认', '第8集只补还没有生成视频的分镜要多少钱？']) {
    expect(parse(input)?.mode, input).not.toBe('execute')
  }
})

it('requires a prior receipt for a counted or reviewed preview, never for a bare card', () => {
  const selected = preparedSelection('第8集', 'old')
  const follow = (input: string) => boardRequest(input, 'next', { round: 'old', prepared: selected })
  for (const wording of ['第8集的3张预览直接生成视频', '刚才的那3张预览生成', '按第8集的3张预览全部生成视频',
    '把上面3预览做成视频', '把上面那3预览做成视频']) {
    const result = follow(wording)
    expect(result?.terms.priorRound).toBe('old')
    expect(result && resolve(result)?.receiptCards).toEqual([803, 801, 802])
    expect(result && resolve(result, rows.slice(1))).toBeUndefined()
  }
  expect(parse('第8集的0张预览提交生成')).toBeUndefined()
  const ambiguous = follow('刚才3个预览直接生成')
  expect(ambiguous && resolve(ambiguous)).toBeUndefined()
  expect(parse('我看过了第8集预览,这集生成视频')?.terms.priorRound).toBe('old')
  expect(parse('我看过了第8集预览')?.mode).not.toBe('execute')
  expect(follow('我选好的8集直接出片')?.choice?.source).toBe('old')
  const quantity = follow('当前选好8集直接生成')
  expect(quantity?.objects.counts).toEqual([{ unit: 'episode', value: 8 }])
  expect(quantity && resolve(quantity)).toBeUndefined()
  expect(follow('把我选好的第8集直接生成')?.choice?.source).toBe('old')
  expect(follow('把它变成视频')?.choice?.source).toBe('old')
  expect(parse('刚才提到的第8集直接生成')?.objects.points[0]?.values).toEqual([8])
  expect(parse('生成第8集,共3张都算上')?.objects.counts).toEqual([{ unit: 'selected', value: 3 }])
  expect(parse('先生成P1,第8集')?.objects.points).toEqual([pack, episode])
  expect(parse('第8集先补齐未完成的现在制作视频')?.terms.missing).toBe(true)
  const quote = boardEvidence.parse(boardMention('报价第8集', 'old', { round: null }))
  const accepted = boardRequest('这批,价格没问题,立即生成视频', 'new', { round: 'old', board: quote })
  expect(accepted?.terms.priorRound).toBe('old')
  expect(accepted && resolve(accepted)?.boundary.slices).toMatchObject([{ episode: 8, include: [1, 2, 3] }])
  const selectedQuote = boardRequest('当前选好的报价合适,生成视频', 'new', { round: 'old', board: quote })
  expect(selectedQuote?.terms.priorRound).toBe('old')
  expect(selectedQuote?.choice?.source).toBe('old')
})

it('does not issue a counted receipt set if the ordered inventory returns an invalid or repeated ID', () => {
  const evidence = boardEvidence.parse(parse('第8集的3张预览直接生成视频'))
  const inventory = vi.spyOn(Inventory, 'orderedCards')
  try {
    inventory.mockReturnValueOnce([803, 0, 802]).mockReturnValueOnce([803, 801, 801])
    expect(resolve(evidence)).toBeUndefined()
    expect(resolve(evidence)).toBeUndefined()
  } finally {
    inventory.mockRestore()
  }
  expect(resolve(evidence)?.receiptCards).toEqual([803, 801, 802])
})

it('rejects mixed corrections and unordered or offset exclusions without losing the first limit', () => {
  const base = request(episode)
  base.terms.batchCeiling = 300
  expect(nextBoardOrder(base, '只生成第8集P1', 'later')?.terms.batchCeiling).toBe(300)
  expect(parse('生成第8到10集,只做首尾2集')?.objects.points[0]?.values).toEqual([8, 10])
  expect(parse('竖屏,生成第8集')?.terms.orientation).toBeDefined()
  for (const input of ['生成第8集,中间那集留给同事', '生成第12、10、8集,中间那集留给同事',
    '生成第8到10集,中间那集审过才发', '生成第8至10集,中间那集给同事,第12集也生成',
    '生成第8集,等我回复', '第8集P1,改成第12集,直接制作', '这轮范围第8集,范围第12集,立即下单',
    '范围第8集,改成第12集,直接生成', '生成第8集,先下单第8集,改为第12集', '范围不变,生成第8集']) {
    expect(parse(input), input).toBeUndefined()
  }
})

it('discards conflicting owners and resolves the named exclusions before considering a card', () => {
  for (const text of ['我的视频第8集第12集', '第8集归我,第12集归小林', '第8集我的分镜,第12集生成视频',
    '第8集归我,我这份我这份生成视频']) {
    expect(splitAssignments(text)?.connected, text).toBe(true)
  }
  for (const extra of ['但跳过第12集', '另外除开第12集', '但第12集除外']) {
    const split = splitAssignments('生成第8集,' + extra)
    expect(split?.held).toEqual([[point('episode', 12)]])
    const allowed = split && assignedOrder(split, 'user', null)
    expect(allowed && resolve(allowed)?.boundary.slices.map(row => row.episode)).toEqual([8])
  }
  expect(splitAssignments('生成第8集,其中1包请配音,是P2')).toBeUndefined()
  expect(splitAssignments('第8集先做,其余集等我通知')?.active).toBe('第8集先做')
  const narrower = assignedOrder({ active: '范围第8集,生成第8集P1', held: [], remaining: false, connected: false }, 'new', null)
  expect(narrower?.choice?.source).toBe('new')
  expect(narrower && resolve(narrower)?.boundary.slices[0]?.include).toEqual([2])
})

it('checks direction, referents and the intersection of an amended episode and its pack', () => {
  const order = parse('生成第8集,改成第12集,生成第12集P1')
  expect(order && resolve(order)?.boundary.slices).toMatchObject([{ episode: 12, include: [1] }])
  expect(parse('生成第8集,改为生成第12集,只生成第12集P1')).toBeUndefined()
  const shared = parse('每集,生成第8和12集P1')
  expect(shared && resolve(shared)?.boundary.slices).toMatchObject([{ episode: 8, include: [2] }, { episode: 12, include: [1] }])
  const middle = parse('第8到10集生成,中间那集我自己做')
  expect(middle?.objects.points[0]?.values).toEqual([8, 10])
  const count = parse('生成第8集,3张都纳入')
  expect(count && resolve(count)?.boundary.slices[0]?.include).toHaveLength(3)
  expect(count && resolve(count, rows.slice(1))).toBeUndefined()
  for (const input of ['出第8集', '范围P1,直接出片', '生成第8集,等通知', '只做8集的正片,生成第12集',
    '生成第8集,告知第10集与第12集P1缺什么资产', '先生成按剧本很长很长的一段没有对象却提到的第8集']) {
    expect(parse(input), input).toBeUndefined()
  }
  for (const text of ['给我,生成第8集', '生成第8集,交付后人工验收', '生成第8集,生成后通知制片', '生成第8集,不要让我确认']) {
    const result = parse(text)
    expect(result && resolve(result)?.boundary.slices.map(row => row.episode), text).toEqual([8])
  }
})

it('cannot turn a conflicted tentative schedule or withheld group into a free selection', () => {
  for (const text of ['清单:第8集P1和第12集全做,先不提交', '第8、12集P1先不付款', '第8集P1和第12集先不提交',
    '第8集的', '我来第8集']) {
    expect(boardMention(text, 'new', { round: null }), text).toBeUndefined()
  }
  const prepared = { episode: 8, round: 'old', choiceOnly: true as const, targets: { source: 'old', missing: false,
    slices: [{ episode: 8, unit: 'pack' as const, include: [1, 2], exclude: [3] }] } }
  const follow = boardRequest('把它们变成视频', 'new', { round: 'old', prepared })
  expect(follow?.choice?.objects.points.at(-1)).toMatchObject({ negative: true, values: [3] })
  expect(follow && resolve(follow)?.boundary.slices[0]?.include).toEqual([2, 3])
})

it('keeps post-production notes separate from the production range and its exclusions', () => {
  for (const text of ['生成第8集,完成后人工验收', '生成第8集,无需征求确认', '生成第8集,范围不变']) {
    const order = parse(text)
    expect(order && resolve(order)?.boundary.slices, text).toMatchObject([{ episode: 8, include: [1, 2, 3] }])
  }
  const ends = parse('生成第8至10集,中间那集不做')
  expect(ends?.objects.points).toMatchObject([{ unit: 'episode', values: [8, 10], negative: false }])
  const inverted = parse('生成第1包,第8集')
  expect(inverted && resolve(inverted)?.boundary.slices).toMatchObject([{ episode: 8, include: [2] }])
  expect(parse('先选第8集这1集')?.mode).toBe('select')
  expect(boardMention('本周', 'new', { round: 'old' })).toBeUndefined()
})

it('does not infer a new order from incompatible or incomplete scope statements', () => {
  for (const text of [
    '生成关于第8集', '生成请完全依照原来已经确定好的整体制作计划的第8集', '生成P1,范围不变', '我选第8集,生成它',
    '把第8集的9999999999999999999999张预览派去生成视频', '第8集P1和第12集P2放下,生成第6集',
    '第8集等通知再制作,第6集生成', '范围第8集,更正,生成第8集P1',
  ]) expect(parse(text), text).toBeUndefined()
})
