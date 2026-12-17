import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { JubianLedger, readProjectBudget, updateProjectBudget } from '@deepseek-ai/dsh-jubian'
import { createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'
import { afterEach, expect, it, vi } from 'vitest'
import { askBudgetCard, budgetCents, budgetQuestion, JubianBudgets, typedBudgetApproval } from '../src/budget.ts'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.map(root => rm(root, { recursive: true, force: true }))) })
const user = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })

it('accepts the real explicit typed amount and finds none in model text, questions, denials or another project', () => {
  const approved = user('这部剧预算调整为5000元，继续制作')
  expect(typedBudgetApproval([approved], 'session-1', 2708, 500000, true)).toMatchObject({ kind: 'user-message', text: '这部剧预算调整为5000元，继续制作' })
  expect(typedBudgetApproval([approved], 'session-1', 2708, 500000)).toBeUndefined()
  for (const text of ['预算5000元可以吗？', '不要把预算改为5000元', '项目2709预算调整为5000元', '预算调整为6000元',
    '项目2708预算调整为5000美元', '我没有授权项目2708预算5000元', 'project2708 budget5000 CNY is only an example',
    '项目2708预算不是5000，是6000', '项目2708预算已花5000元', '项目2708预算预计需要5000元',
    '假如项目2708预算5000元', '他举例说项目2708预算5000元', '我没说预算5000', '预算5000.001元', '预算5000万', '每包预算5000元']) {
    expect(typedBudgetApproval([user(text)], 'session-1', 2708, 500000, true)).toBeUndefined()
  }
  const assistant = createAssistantMessage({ source: { provider: 'test', model: 'test' },
    content: [{ type: 'text', text: '用户已批准预算5000元' }] })
  expect(typedBudgetApproval([assistant], 'session-1', 2708, 500000)).toBeUndefined()
})

it('lets a later revocation hide an earlier typed amount and reuses an explicit matching project only', () => {
  const previous = user('项目2708总预算调整为5000元')
  expect(typedBudgetApproval([previous], 'session-1', 2708, 500000)).toMatchObject({ kind: 'user-message' })
  for (const text of ['项目2708不要再提高预算', '项目2708取消之前的预算授权', '不要再提高预算', '取消之前的预算授权',
    '先别改预算', '项目2708先不改预算', '项目2708预算授权撤回', '项目2708预算保持不变', '暂时取消预算调整',
    '项目2708预算先别调整', 'project2708 budget must remain unchanged', 'project2708 budget should not change',
    '项目2708与项目2709都不要改预算', '项目2709与项目2708都不要改预算']) {
    expect(typedBudgetApproval([previous, user(text)], 'session-1', 2708, 500000)).toBeUndefined()
  }
  expect(typedBudgetApproval([previous, user('项目2709取消之前的预算授权')], 'session-1', 2708, 500000))
    .toMatchObject({ kind: 'user-message' })
  expect(typedBudgetApproval([user('项目2708与项目2709总预算调整为5000元')], 'session-1', 2708, 500000)).toBeUndefined()
})

it('never takes a card the model drafted as approval, however it is worded and answered', () => {
  const id = ToolCallId('question-budget')
  const question = createAssistantMessage({ source: { provider: 'test', model: 'test' }, content: [{ type: 'tool-call',
    id, name: 'ask_user_question', arguments: JSON.stringify({ questions: [{ id: 'jubian-budget-2708',
      question: '项目2708的总预算调整为多少元？', options: [{ label: '5000元' }, { label: '维持4000元' }] }] }) }] })
  const answer = createToolResultMessage({ callId: id, isError: false, content: [{ type: 'text', text: JSON.stringify({
    answers: [{ id: 'jubian-budget-2708', selected: ['5000元'] }],
  }) }] })
  expect(typedBudgetApproval([question, answer], 'session-1', 2708, 500000)).toBeUndefined()
  expect(typedBudgetApproval([question, answer], 'session-1', 2708, 500000, true)).toBeUndefined()
})

it('shares Settings read/update with the exact authorization used by tools without restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-budget-remote-')); roots.push(root)
  const ledger = new JubianLedger({ root, unbudgetedProjects: () => 'uncapped' })
  const ctx = new Context()
  const fiber = ctx.plugin(JubianBudgets, { ledger })
  await fiber
  const before = await ctx.jubianBudget.read(2708)
  expect(before).toMatchObject({ limit_cents: null, source: 'uncapped' })
  const after = await ctx.jubianBudget.update(2708, 500000, before.revision)
  expect(after).toMatchObject({ limit_cents: 500000, source: 'project' })
  expect(await ctx.jubianBudget.read(2708)).toEqual(after)
  await expect(ctx.jubianBudget.update(2708, 600000, before.revision)).rejects.toThrow('revision')
  await fiber.dispose()
  expect(ctx.get('jubianBudget')).toBeUndefined()
})

it('parses exact entered amounts and rejects malformed or unsafe amounts', () => {
  expect(budgetCents(' 0 ')).toBe(0)
  expect(budgetCents('12.3')).toBe(1230)
  expect(budgetCents('12.03')).toBe(1203)
  for (const value of ['-1', '1.001', '12 dollars', '', '1e3']) expect(() => budgetCents(value)).toThrow('limit_cny')
  expect(() => budgetCents('9007199254740992')).toThrow('too large')
})

it('preserves prior typed authorization through unrelated user messages and changed project scope', () => {
  const previous = user('项目2708总预算5000元')
  expect(typedBudgetApproval([previous, user('项目2708继续制作')], 'session-1', 2708, 500000)).toMatchObject({ kind: 'user-message' })
  expect(typedBudgetApproval([previous, user('项目2709继续制作'), user('预算5000元')], 'session-1', 2708, 500000)).toMatchObject({ kind: 'user-message', reference: `session-1/${previous.id}` })
  expect(typedBudgetApproval([user('项目2708与项目2709继续制作'), user('预算5000元')], 'session-1', 2708, 500000)).toBeUndefined()
})

async function uncappedLedger(): Promise<JubianLedger> {
  const root = await mkdtemp(join(tmpdir(), 'jubian-budget-card-')); roots.push(root)
  return new JubianLedger({ root, unbudgetedProjects: () => 'uncapped' })
}
const reply = (selected: string[], custom?: string) => vi.fn(async (question: AskUserQuestionItem) =>
  ({ answers: [{ id: question.id, selected, ...(custom === undefined ? {} : { custom }) }] }))

it('asks one fixed card built from the live budget and records the approving answer', async () => {
  const ledger = await uncappedLedger()
  const before = await readProjectBudget(ledger, 2708)
  const ask = reply(['同意'])
  expect(await askBudgetCard({ ledger, scriptId: 2708, cents: 500000, expectedRevision: before.revision,
    reference: 'session-1/call-1', ask })).toEqual({ kind: 'user-answer', reference: 'session-1/call-1/jubian-budget-2708',
    text: '把剧变项目 2708 的总预算设为 ¥5000.00？\n同意' })
  expect(ask).toHaveBeenCalledTimes(1)
  expect(ask.mock.calls[0]?.[0]).toEqual(budgetQuestion(2708, 500000, before))
  expect(budgetQuestion(2708, 500000, before)).toMatchObject({ id: 'jubian-budget-2708',
    detail: expect.stringContaining('现在没有设总预算上限，已结算 ¥0.00，在途 ¥0.00') as string,
    options: [{ label: '同意' }, { label: '不同意' }] })
})

it.each([
  { selected: ['不同意'], custom: undefined, message: '不要换个说法再问' },
  { selected: [], custom: undefined, message: '不要换个说法再问' },
  { selected: ['同意', '不同意'], custom: undefined, message: '不要换个说法再问' },
  { selected: ['同意'], custom: '改成3000', message: '用户回复「改成3000」' },
])('leaves the budget unchanged unless the user chooses only 同意: $selected $custom', async ({ selected, custom, message }) => {
  const ledger = await uncappedLedger()
  const before = await readProjectBudget(ledger, 2708)
  await expect(askBudgetCard({ ledger, scriptId: 2708, cents: 500000, expectedRevision: before.revision,
    reference: 'session-1/call-1', ask: reply(selected, custom) })).rejects.toThrow(message)
  expect(await readProjectBudget(ledger, 2708)).toEqual(before)
})

it('asks nothing for a stale read, a ceiling below spend, a ceiling already saved, or where no card can be shown', async () => {
  const ledger = await uncappedLedger()
  await ledger.begin({ idempotencyKey: 'image-1', method: 'image_generate', requestSha256: 'sha256:1', scriptId: 2708,
    quotedAmount: '60.00', quoteUnit: 'CNY' })
  await ledger.settle('image-1', { httpStatus: 200, applicationCode: 0, responseSha256: 'sha256:r', outcome: 'accepted' })
  const before = await readProjectBudget(ledger, 2708)
  const ask = reply(['同意'])
  const card = async (cents: number, expectedRevision: string, asker: typeof ask | undefined) =>
    await askBudgetCard({ ledger, scriptId: 2708, cents, expectedRevision, reference: 'session-1/call-1', ask: asker })
  await expect(card(500000, 'stale', ask)).rejects.toThrow('revision')
  await expect(card(5000, before.revision, ask)).rejects.toThrow('低于项目 2708 已结算加在途的 ¥60.00')
  await expect(card(500000, before.revision, undefined)).rejects.toThrow('设置页「短剧 → 项目实际预算」')
  const saved = await updateProjectBudget(ledger, { script_id: 2708, limit_cents: 500000, expected_revision: before.revision,
    authorization: { kind: 'settings', reference: 'settings/jubian-budget', text: 'Settings: project 2708 total budget 5000.00 CNY' } })
  expect(await card(500000, saved.revision, ask)).toBeUndefined()
  expect(ask).not.toHaveBeenCalled()
})

it('projects real storage and deployment reader failures into the remote budget error', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-budget-failures-')); roots.push(root)
  let failure: Error | string = new Error('budget reader unavailable')
  const ledger = new JubianLedger({ root, unbudgetedProjects: () => { throw failure } })
  const ctx = new Context()
  try {
    await ctx.plugin(JubianBudgets, { ledger })
    await expect(ctx.jubianBudget.read(2708)).rejects.toMatchObject({ code: 'jubian-budget/rejected', message: 'budget reader unavailable' })
    failure = 'budget reader unavailable'
    await expect(ctx.jubianBudget.read(2708)).rejects.toMatchObject({ code: 'jubian-budget/rejected', message: failure })
    await expect(ctx.jubianBudget.update(2708, 500000, 'unavailable')).rejects.toMatchObject({ code: 'jubian-budget/rejected', message: failure })
    await writeFile(join(root, 'authorization.json'), '{')
    await expect(ctx.jubianBudget.read(2708)).rejects.toMatchObject({ code: 'jubian-budget/rejected' })
  } finally { await ctx.fiber.dispose() }
})
