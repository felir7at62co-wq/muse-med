/** A finished child's closing text is bounded for its parent; the whole text is saved for the parent to read. */
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import SubagentRuntime from '../src/index.ts'
import * as ReportBounds from '../src/report-bound.ts'
import { boundClosingText, closingTextLength, reportCap } from '../src/report-bound.ts'
import { mountLocalActivations } from './local-activation.ts'
import { bindSubagentActivation } from './manager-internals.ts'
import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'

const limits = { maxChars: 12_000, budgetChars: 48_000 }

it('gives each simultaneous child its share of the budget, never below the floor or above the maximum', () => {
  expect(reportCap(limits, 1)).toBe(12_000)
  expect(reportCap(limits, 4)).toBe(12_000)
  expect(reportCap(limits, 8)).toBe(6000)
  expect(reportCap(limits, 24)).toBe(2000)
  expect(reportCap(limits, 500)).toBe(2000)
  expect(reportCap(limits, 0)).toBe(12_000)
  expect(reportCap({ maxChars: 1500, budgetChars: 48_000 }, 500)).toBe(1500)
  expect(reportCap({ maxChars: 12_000, budgetChars: 0 }, 500)).toBe(12_000)
  expect(reportCap({ maxChars: 0, budgetChars: 48_000 }, 2)).toBeUndefined()
})

it('keeps text that fits and otherwise shows its start and end around a note naming the saved file', async () => {
  const fits: { type: 'text'; text: string }[] = [{ type: 'text', text: 'short' }]
  expect(await boundClosingText(fits, 5, async () => { throw Error('nothing to save') })).toBe(fits)
  expect(closingTextLength([{ type: 'text', text: 'ab' }, { type: 'text', text: '' }, { type: 'text', text: 'cd' }])).toBe(6)
  const saved: string[] = []
  const long = [{ type: 'text' as const, text: `HEAD${'x'.repeat(980)}` }, { type: 'text' as const, text: `${'y'.repeat(990)}TAIL` }]
  const bounded = await boundClosingText(long, 100, async (text) => { saved.push(text); return '/work/.muse/subagent-reports/a.md' })
  expect(saved).toEqual([`HEAD${'x'.repeat(980)}\n\n${'y'.repeat(990)}TAIL`])
  expect(bounded).toHaveLength(1)
  const text = (bounded[0] as { text: string }).text
  expect(text.startsWith('HEAD')).toBe(true)
  expect(text.endsWith('TAIL')).toBe(true)
  expect(text).toContain('[This report has 1980 characters; the 1880 in the middle are omitted here. '
    + 'The complete report is saved at /work/.muse/subagent-reports/a.md; read the part you need from that file.]')
  expect(text.length).toBeLessThan(400)
  const unsaved = await boundClosingText(long, 100, async () => undefined)
  expect((unsaved[0] as { text: string }).text).toContain('The complete report could not be saved.]')
})

it.each([9, 11])('keeps surrogate pairs intact with a %i-character limit', async (cap) => {
  const bounded = await boundClosingText([{ type: 'text', text: '🎬'.repeat(100) }], cap, async () => undefined)
  const text = (bounded[0] as { text: string }).text
  expect(text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u)
  expect(text).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u)
})

async function settleWith(
  config: object, childText: string, cwd: string | undefined, delivery: 'normal' | 'detached' | 'failed' = 'normal',
) {
  const ctx = new Context()
  await mountLocalActivations(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime, config)
  await ctx.plugin(Spawn, { providerName: 'spawn' })
  const adapter = new MockAdapter([textResponse(childText), textResponse('Parent received the report.')])
  ctx.llm.registerAdapter(['mock'], adapter)
  const parent = await ctx.agentLoop.create(SessionId('parent'), { provider: 'mock', model: 'mock' }, cwd === undefined ? {} : { cwd })
  const original = boundClosingText
  const shorten = delivery === 'normal' ? undefined : vi.spyOn(ReportBounds, 'boundClosingText')
  const warn = delivery === 'failed' ? vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {}) : undefined
  const get = ctx.agents.get.bind(ctx.agents)
  let restoreLookup: (() => void) | undefined
  if (delivery === 'detached') {
    shorten?.mockImplementationOnce(async (...args) => {
      const bounded = await original(...args)
      const lookup = vi.spyOn(ctx.agents, 'get').mockImplementation(id => id === parent.id ? undefined : get(id))
      restoreLookup = () => { lookup.mockRestore() }
      return bounded
    })
  } else if (delivery === 'failed') {
    shorten?.mockRejectedValueOnce(new Error('Fixture report preparation failed'))
  }
  const activation = await ctx.subagents.startActivation({
    provider: 'spawn', label: 'Write the report', delivery: 'parent', signal: new AbortController().signal,
    parent, prompt: [{ type: 'text', text: 'Write the long report.' }],
  })
  try {
    await ctx.subagents.waitForTreeWork(parent)
    await parent.whenIdle()
    const notices = adapter.requests[1]?.messages.filter(message => message.role === 'user')
    if (shorten !== undefined) expect(shorten).toHaveBeenCalledOnce()
    if (warn !== undefined) {
      const warnings = warn.mock.calls.map(([message]) => String(message))
      expect(warnings.some(message => message.includes('settlement notice was not delivered to its parent')
        && message.includes('Fixture report preparation failed'))).toBe(true)
    }
    return JSON.stringify(notices ?? [])
  } finally {
    restoreLookup?.()
    shorten?.mockRestore()
    warn?.mockRestore()
    await activation.dispose()
    await ctx.fiber.dispose()
  }
}

it('delivers a long report shortened, with the whole report saved in the parent working directory', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-report-cap-'))
  try {
    const report = `START-OF-REPORT ${'detail '.repeat(400)}END-OF-REPORT`
    const delivered = await settleWith({ maxReportCharacters: 500, reportBudgetCharacters: 0 }, report, cwd)
    expect(delivered).toContain('START-OF-REPORT')
    expect(delivered).toContain('END-OF-REPORT')
    expect(delivered).toContain(`This report has ${report.length} characters`)
    expect(delivered.length).toBeLessThan(2000)
    const saved = await readdir(join(cwd, '.muse', 'subagent-reports'))
    expect(saved).toHaveLength(1)
    const path = join(cwd, '.muse', 'subagent-reports', saved[0]!)
    expect(await readFile(path, 'utf8')).toBe(report)
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600)
    expect(delivered).toContain(`The complete report is saved at ${path.replaceAll('\\', '\\\\')}`)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

it('says so when the whole report could not be saved, because the parent has no usable working directory', async () => {
  const delivered = await settleWith({ maxReportCharacters: 500, reportBudgetCharacters: 0 }, 'z'.repeat(5000), join(tmpdir(), 'dsh-no-such-directory'))
  expect(delivered).toContain('The complete report could not be saved.]')
  expect(delivered.length).toBeLessThan(2000)
})

it('does not wake a parent that left the registry while its child report was being saved', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-report-detached-'))
  try {
    const report = 'recorded details '.repeat(200)
    const delivered = await settleWith({ maxReportCharacters: 500, reportBudgetCharacters: 0 }, report, cwd, 'detached')
    expect(delivered).toBe('[]')
    const saved = await readdir(join(cwd, '.muse', 'subagent-reports'))
    expect(saved).toHaveLength(1)
    expect(await readFile(join(cwd, '.muse', 'subagent-reports', saved[0]!), 'utf8')).toBe(report)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

it('logs a failed report preparation and settles without waking the parent', async () => {
  const delivered = await settleWith({ maxReportCharacters: 500, reportBudgetCharacters: 0 }, 'details '.repeat(500), undefined, 'failed')
  expect(delivered).toBe('[]')
})

it('delivers a report whole when it fits, and every report whole when the bound is switched off', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-report-cap-'))
  try {
    expect(await settleWith({}, 'a short report', cwd)).toContain('a short report')
    const long = 'w'.repeat(20_000)
    expect(await settleWith({ maxReportCharacters: 0 }, long, cwd)).toContain(long)
    await expect(readdir(join(cwd, '.muse'))).rejects.toThrow()
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

it('bounds a long message a child sends to its parent the same way and keeps its other blocks', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-report-cap-'))
  try {
    const ctx = new Context()
    await mountLocalActivations(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, { agents: [] })
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime, { maxReportCharacters: 500, reportBudgetCharacters: 0 })
    const adapter = new MockAdapter([textResponse('Parent read the message.')])
    ctx.llm.registerAdapter(['mock'], adapter)
    const parent = await ctx.agentLoop.create(SessionId('parent'), { provider: 'mock', model: 'mock' }, { cwd })
    const child = await ctx.agentLoop.create(SessionId('报告'), { provider: 'mock', model: 'mock' }, { cwd })
    bindSubagentActivation(ctx, child, parent)
    const long = `MESSAGE-START ${'finding '.repeat(500)}MESSAGE-END`
    await ctx.subagents.sendMessage(child, parent.id, [{ type: 'text', text: long }], { signal: new AbortController().signal })
    await parent.whenIdle()
    const delivered = JSON.stringify(adapter.requests[0]!.messages.filter(message => message.role === 'user'))
    expect(delivered).toContain('MESSAGE-START')
    expect(delivered).toContain('MESSAGE-END')
    expect(delivered).toContain(`This report has ${long.length} characters`)
    expect(delivered.length).toBeLessThan(2500)
    const saved = await readdir(join(cwd, '.muse', 'subagent-reports'))
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatch(/^agent-.*\.md$/u)
    expect(await readFile(join(cwd, '.muse', 'subagent-reports', saved[0]!), 'utf8')).toBe(long)
    await ctx.fiber.dispose()
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})
