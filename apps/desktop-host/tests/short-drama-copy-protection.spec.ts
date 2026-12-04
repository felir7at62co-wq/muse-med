/** Exercise delivery-folder ownership from Desktop's mounted editing policy. */
import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import * as EditingPolicy from '../src/editing-policy.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

describe('unattended PowerShell delivery copy scope', () => {
  it('labels only the owning bound project of a current explicitly unattended worker', async () => {
    const root = await mkdtemp(join(tmpdir(), 'muse-delivery-copy-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const nestedProduction = join(root, 'short-drama'), directProduction = join(root, 'normal-project')
    for (const project of [nestedProduction, directProduction]) {
      await mkdir(project)
      await writeFile(join(project, 'project_config.json'), '{"jubian_script_id":7241}')
    }
    const agent = (cwd?: string): Agent => ({ session: { header: { cwd } } }) as Agent
    const ordinary = agent(directProduction), nested = agent(nestedProduction), direct = agent(directProduction),
      unbound = agent(root), noDirectory = agent()
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(EditingPolicy)
    const roots = (subject?: Agent) => ctx.serial('pwsh/copy-protection-roots', { agent: subject } as ToolExecution)
    await expect(roots(ordinary)).resolves.toBeUndefined()
    ctx.provide('sessionCoordinator', { isUnattendedProduction: (subject: Agent) => [nested, direct, unbound].includes(subject) } as Context['sessionCoordinator'])
    await expect(roots()).resolves.toBeUndefined()
    await expect(roots(noDirectory)).resolves.toBeUndefined()
    await expect(roots(ordinary)).resolves.toBeUndefined()
    await expect(roots(unbound)).resolves.toBeUndefined()
    await expect(roots(direct)).resolves.toEqual([join(directProduction, '视频', '交付视频')])
    await expect(roots(nested)).resolves.toEqual([join(nestedProduction, '视频', '交付视频'), join(root, '视频', '交付视频')])
  })
})
