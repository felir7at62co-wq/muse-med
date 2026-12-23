import { expect, it } from 'vitest'
import { boardContext } from '../src/board-context.ts'
import { operatorParts, operatorProof, proposalRelation } from '../src/operator-boundary.ts'
import { activePlanAside, progressAside } from '../src/progress-aside.ts'

const read = (text: string) => progressAside(text, boardContext.neutralContinuation)
const proof = (text: string) => operatorProof(text, 'owner', undefined, true, undefined, text)

it('allows an acknowledgement before a pack question but not a new target', () => {
  const ask = (text: string) => activePlanAside(text, boardContext.neutralContinuation)
  expect(ask('')).toBe(false)
  expect(ask('这1包有结果了吗?')).toBe(true)
  expect(ask('收到,这1包有结果了吗?')).toBe(true)
  expect(ask('改第6集,这1包有结果了吗?')).toBe(false)
})

it.each(['按目前的速度', '第5集出片后'])('reads one duration after %s without swallowing the next instruction', (lead) => {
  expect(read(lead)).toBe(false)
  expect(read(lead + ',还要多久?')).toBe(true)
  expect(read(lead + ',还要多久?,先暂停')).toBe(false)
  expect(read(lead + ',还要多久?,换到项目91')).toBe(false)
})

it('requires a measurement on both sides of a shared time reference', () => {
  expect(read('现在进度和费用分别是多少?')).toBe(true)
  expect(read('和目前进度')).toBe(false)
  expect(read('现在进度和')).toBe(false)
  expect(read('当前进度,以及先等我确认')).toBe(false)
})

it('uses the whole shot inventory only with a production instruction and no further restriction', () => {
  const basis = '所有镜头用现有分镜'
  const order = '第5集视频直接生成'
  expect(boardContext.collect([order, basis, ' '])[1]).toMatchObject({ inventoryInput: true, completeInput: true })
  expect(boardContext.collect([order, basis, '先暂停'])[1]?.completeInput).toBeUndefined()
  expect(boardContext.collect(['第5集先不生成', basis])[1]?.completeInput).toBeUndefined()
})

it('does not compress excluded or plural subjects to a single production target', () => {
  expect(operatorParts.wholeStoryboardAction('第5集所有分镜开拍')).toBe('第5集开拍')
  expect(operatorParts.wholeStoryboardAction('除第5集所有分镜开拍')).toBeUndefined()
  expect(operatorParts.wholeStoryboardAction('第5集和第6集所有分镜开拍')).toBeUndefined()
  expect(operatorParts.wholeStoryboardAction('第5集所有分镜开拍,先别做')).toBeUndefined()
  expect(operatorParts.directPackProduct('第5集P2')).toBeUndefined()
})

it.each([
  { order: '第5集P1到P2生成视频', episodes: [5], include: [1, 2] },
  { order: '第5集和第6集P2生成视频', episodes: [5, 6], include: [2] },
])('preserves all coordinates instead of returning one card for $order', ({ order, episodes, include }) => {
  expect(operatorParts.directPackProduct(order)).toBeUndefined()
  expect(proposalRelation(order, 'owner')?.slices).toEqual(episodes.map(episode => ({ episode, unit: 'pack', include, exclude: [] })))
})

it.each([
  '第5集视频', '第5集P2', '第5集视频,请生成视频,先等我确认', '第5集P2生成视频,暂缓操作',
  '第5集视频交给甲方生成', '改成第12集P2,暂缓制作', '生成第5集视频,先审成片再提交',
  '生成第5集视频,成片我自己验收,先等我确认再提交',
])('requires an unblocked production action in both submission paths: %s', (text) => {
  const result = proof(text)
  expect(result.boundary).toBeUndefined()
  expect(result.evidence.missing).toEqual(['immediate_action'])
  expect(proposalRelation(text, 'owner')).toBeUndefined()
})

it('keeps personal final review attached without treating it as prior approval', () => {
  const text = '生成第5集视频,成片我自己验收'
  const result = proof(text)
  expect(result.boundary).toEqual({ source: 'owner', slices: [{ episode: 5, unit: 'episode', include: [], exclude: [] }], missing: false })
  expect(result.evidence.clauses[1]?.roles).toEqual(['finishing', 'final_review'])
  expect(proposalRelation(text, 'owner')).toEqual(result.boundary)
})
