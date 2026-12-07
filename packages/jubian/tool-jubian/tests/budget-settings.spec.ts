/**
 * The ledger policy for projects without a saved budget, as the paid-call path reads it.
 *
 * The product policy is only readable while the drama row publishes a namespace:
 * the settings service skips a row whose schema declares no volatile field, and
 * this reader then finds no section at all. Both halves are asserted here — the
 * uncapped policy a serving composition yields, and what a composed settings
 * service that serves no such section makes the paid call do.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { JubianLedger, checkBudget } from '@deepseek-ai/dsh-jubian'
import { expect, it, vi } from 'vitest'
import { unbudgetedProjectPolicy } from '../src/budget-settings.ts'

/**
 * A host context whose settings service describes the sections handed in.
 * @param sections - One `[namespace, value]` pair per descriptor `describe()` answers.
 * @returns The context, carrying a settings service and cordis's own logger.
 */
function context(sections: readonly (readonly [string, unknown])[] = []): Context {
  const ctx = new Context()
  ctx.provide('settings', { describe: () => sections.map(([ns, value]) => ({ ns, value })) })
  return ctx
}

it('sends projects without a saved budget uncapped while the drama section is served', () => {
  const ctx = context([['drama-settings', { bgmDir: '' }]])
  const warn = vi.spyOn(ctx.logger, 'warn')
  expect(unbudgetedProjectPolicy(ctx)).toBe('uncapped')
  expect(warn).not.toHaveBeenCalled()
})

it('keeps manual authorization when the deployment composes no settings provider', () => {
  const ctx = new Context()
  const warn = vi.spyOn(ctx.logger, 'warn')
  expect(unbudgetedProjectPolicy(ctx)).toBe('refuse')
  expect(warn).not.toHaveBeenCalled()
})

it('warns about a composed settings service that serves no readable drama section', () => {
  const ctx = context([['drama-settings', 'not a section']])
  const warn = vi.spyOn(ctx.logger, 'warn')
  expect(unbudgetedProjectPolicy(ctx)).toBe('refuse')
  expect(warn).toHaveBeenCalledOnce()
  const [format, ...args] = warn.mock.calls[0] as [string, ...unknown[]]
  expect(format).toContain('not sent uncapped')
  expect(args).toEqual(['drama-settings', 'drama-settings'])
})

it('refuses a paid call of an unsaved project when the drama section cannot be read', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-unreadable-budget-'))
  try {
    // No drama section and no authorization file: the composition did not choose the
    // uncapped product policy, so the only safe answer is manual authorization.
    const ledger = new JubianLedger({ root, unbudgetedProjects: () => unbudgetedProjectPolicy(context()) })
    const decision = await checkBudget({ ledger, method: 'image_generate', scriptId: 2708,
      quote: { amount: '1.00', unit: 'CNY' } })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('authorization.json')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
