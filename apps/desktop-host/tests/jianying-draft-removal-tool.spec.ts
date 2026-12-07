/** Exercise named draft removal through the Native tool and scoped human questions. */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import { Session, SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as Native from '@deepseek-ai/dsh-tool-executor-native'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import UserQuestions, { type AskUserQuestionAnswer, type AskUserQuestionRequest } from '@deepseek-ai/dsh-user-questions'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { registerDraftRemovalTool } from '../src/jianying-draft-removal-tool.ts'

const draftName = 'EP01 原草稿'
const contentName = 'draft_content.json'
const original = '{"draft":"EP01 original"}'
const approved: AskUserQuestionAnswer = {
  answers: [{ id: 'jianying-draft-removal', selected: ['移除这一份草稿'] }],
}

afterEach(() => { vi.useRealTimers() })

async function fixture(omit?: 'questions' | 'registry') {
  const ctx = new Context()
  const scratch = await realpath(tmpdir())
  const prefix = 'muse-draft-removal-tool-'
  const workspace = await mkdtemp(join(scratch, prefix))
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    const verified = await realpath(workspace)
    if (dirname(verified) !== scratch || !basename(verified).startsWith(prefix)) {
      throw new Error('Draft removal fixture escaped its scratch directory')
    }
    await rm(verified, { recursive: true, force: true })
  })

  const library = join(workspace, 'jianying-library')
  const draftPath = join(library, draftName)
  const siblingPath = join(library, 'EP03 原草稿')
  await mkdir(draftPath, { recursive: true })
  await mkdir(siblingPath)
  await writeFile(join(draftPath, contentName), original)
  await writeFile(join(siblingPath, contentName), '{"draft":"EP03 sibling"}')
  await ctx.plugin(SessionProjections)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  await ctx.plugin(Native)
  if (omit !== 'questions') await ctx.plugin(UserQuestions)
  if (omit !== 'registry') {
    await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access', workspaceRoot: workspace })
    ctx.sandboxPolicy.registerProtectedWriteRoot(library)
  }
  await ctx.plugin({ inject: ['tools'], apply: registerDraftRemovalTool })

  const id = SessionId('jianying-removal-fixture')
  const agent = {
    id,
    ctx: ctx.plugin(() => {}).ctx,
    session: Session.create(id, undefined, { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false, cwd: workspace }),
  } as Agent
  await ctx.agents.register(agent)
  let callCount = 0
  return {
    ctx, agent, library, draftPath, siblingPath,
    call: (withAgent = true) => executeModelToolFixture(ctx, {
      name: 'jianying_draft_remove', arguments: { draft_path: draftPath },
      callId: ToolCallId(`remove-draft-${++callCount}`), signal: new AbortController().signal,
      ...withAgent ? { agent } : {},
    }),
  }
}

it.each([
  ['the removal option', approved],
  ['an explicit reply in the confirmation card', { answers: [{ id: 'jianying-draft-removal', selected: [], custom: ' 可以 ' }] }],
] satisfies [string, AskUserQuestionAnswer][])('shows the exact draft and moves only that draft after %s', async (_kind, accepted) => {
  const f = await fixture()
  const displayed = Promise.withResolvers<AskUserQuestionRequest>()
  const response = Promise.withResolvers<AskUserQuestionAnswer>()
  const answer = vi.fn((request: AskUserQuestionRequest) => {
    displayed.resolve(request)
    return response.promise
  })
  f.ctx.on('user-questions/request', answer)

  const run = f.call()
  const card = await Promise.race([displayed.promise, run.then((value) => {
    throw new Error(`Draft removal skipped the expected confirmation: ${JSON.stringify(value)}`)
  })])
  expect(card.wait).toBeUndefined()
  expect(card.questions).toHaveLength(1)
  expect(card.questions[0]?.detail).toContain(`草稿名称：${draftName}\n    完整路径：${f.draftPath}\n\n确认后，`)
  expect(card.questions[0]).toMatchObject({
    id: 'jianying-draft-removal',
    intent: { kind: 'approval', approve: '移除这一份草稿', reject: '保留草稿' },
    options: [{ label: '保留草稿' }, { label: '移除这一份草稿' }],
  })
  expect(await readFile(join(f.draftPath, contentName), 'utf8')).toBe(original)
  response.resolve(accepted)

  const result = await run
  expect(result.isError).toBe(false)
  expect(result.value).toMatchObject({ status: 'removed', draft_path: f.draftPath })
  const recovery = result.value && typeof result.value === 'object' && 'recovery_path' in result.value
    ? result.value.recovery_path : undefined
  if (typeof recovery !== 'string') throw new Error('The removal result has no recovery directory')
  expect(dirname(dirname(recovery))).toBe(dirname(f.library))
  await expect(readFile(join(f.draftPath, contentName), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(join(recovery, contentName), 'utf8')).toBe(original)
  expect(await readFile(join(f.siblingPath, contentName), 'utf8')).toBe('{"draft":"EP03 sibling"}')
  expect(answer).toHaveBeenCalledOnce()
})

it('exposes a distinct recovery outcome and both paths to tool callers', async () => {
  const f = await fixture()
  expect(f.ctx.tools.get('jianying_draft_remove')?.output.schema).toMatchObject({
    properties: {
      status: { enum: ['preserved', 'removed', 'recovery_required'] },
      draft_path: { type: 'string' }, recovery_path: { type: 'string' }, message: { type: 'string' },
    },
  })
})

it.each([
  ['refusal', { answers: [{ id: 'jianying-draft-removal', selected: ['保留草稿'] }] }],
  ['missing selection', { answers: [] }],
  ['two answers to the same question', { answers: [...approved.answers, ...approved.answers] }],
  ['free text that repeats the positive label', { answers: [{ id: 'jianying-draft-removal', selected: [], custom: '移除这一份草稿' }] }],
  ['a conditional reply', { answers: [{ id: 'jianying-draft-removal', selected: [], custom: '可以，但先不要删' }] }],
  ['a reply contradicting its selection', { answers: [{ id: 'jianying-draft-removal', selected: ['保留草稿'], custom: '可以' }] }],
  ['ambiguous multiple selection', { answers: [{ id: 'jianying-draft-removal', selected: ['保留草稿', '移除这一份草稿'] }] }],
  ['answer to a different question', { answers: [{ id: 'different-question', selected: ['移除这一份草稿'] }] }],
] satisfies [string, AskUserQuestionAnswer][])('preserves the original with %s', async (_kind, response) => {
  const f = await fixture()
  f.ctx.on('user-questions/request', () => Promise.resolve(response))
  expect((await f.call()).value).toEqual({ status: 'preserved', draft_path: f.draftPath })
  expect(await readFile(join(f.draftPath, contentName), 'utf8')).toBe(original)
})

it('preserves the original with no UI or no live requesting agent', async () => {
  const f = await fixture()
  f.agent.session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: '可以' }],
  }), { surfaceOp: 'append' })
  expect((await f.call()).value).toEqual({ status: 'preserved', draft_path: f.draftPath })
  const answer = vi.fn(() => Promise.resolve(approved))
  f.ctx.on('user-questions/request', answer)
  expect((await f.call(false)).value).toEqual({ status: 'preserved', draft_path: f.draftPath })
  expect(answer).not.toHaveBeenCalled()
  expect(await readFile(join(f.draftPath, contentName), 'utf8')).toBe(original)
})

it.each(['questions', 'registry'] as const)('preserves the original without the %s service', async (omit) => {
  const f = await fixture(omit)
  expect((await f.call()).value).toEqual({ status: 'preserved', draft_path: f.draftPath })
  expect(await readFile(join(f.draftPath, contentName), 'utf8')).toBe(original)
})

it('releases the tool after the deadline and ignores late approval', async () => {
  const f = await fixture()
  const displayed = Promise.withResolvers<AskUserQuestionRequest>()
  const response = Promise.withResolvers<AskUserQuestionAnswer>()
  f.ctx.on('user-questions/request', (request) => {
    displayed.resolve(request)
    return response.promise
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

  const run = f.call()
  const card = await Promise.race([displayed.promise, run.then((value) => {
    throw new Error(`Draft removal skipped the expected confirmation: ${JSON.stringify(value)}`)
  })])
  await vi.advanceTimersByTimeAsync(120_000)
  expect((await run).value).toEqual({ status: 'preserved', draft_path: f.draftPath })
  expect(card.signal?.aborted).toBe(true)
  response.resolve(approved)
  expect(await readFile(join(f.draftPath, contentName), 'utf8')).toBe(original)
})
