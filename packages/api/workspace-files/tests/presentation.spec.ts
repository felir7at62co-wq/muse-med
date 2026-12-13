/** Presentation hints are optional, bounded to a complete authorized read and invalidated by changed bytes. */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Events } from '@deepseek-ai/cordis'
import { openWorkspace, signal, type Harness } from './harness.ts'

let harness: Harness
beforeEach(async () => { harness = await openWorkspace('dsh-workspace-presentation-') })
afterEach(async () => { vi.restoreAllMocks(); await harness.dispose() })

it('keeps reads unchanged when no presentation provider is registered', async () => {
  await writeFile(join(harness.workspace, 'text.md'), 'a\nb\n')
  const result = await harness.endpoint().read(harness.scope, 'text.md', {}, signal())
  expect(result.presentation).toBeUndefined()
  expect(result.text).toBe('a\nb')
})

it('offers only a complete first page to providers and reads its content once', async () => {
  await writeFile(join(harness.workspace, 'text.md'), 'a\nb\n')
  const provider = vi.fn<Events['workspace-files/presentation']>(async (_scope, _page, _signal, next) => { await next(); return 'source-lines' })
  harness.ctx.on('workspace-files/presentation', provider)
  const read = vi.spyOn(harness.ctx.fs, 'streamText')
  const result = await harness.endpoint().read(harness.scope, 'text.md', {}, signal())
  expect(result.presentation).toBe('source-lines')
  expect(provider).toHaveBeenCalledOnce()
  expect(provider.mock.calls[0]?.[0]).toEqual(harness.scope)
  expect(provider.mock.calls[0]?.[1]).toMatchObject({ offset: 1, eof: true, text: 'a\nb', version: result.version })
  expect(read).toHaveBeenCalledOnce()
})

it('does not ask for a suggestion for truncated or later pages', async () => {
  await writeFile(join(harness.workspace, 'text.md'), 'a\nb\nc\n')
  const provider = vi.fn<Events['workspace-files/presentation']>(async (_scope, _page, _signal, next) => { await next(); return 'source-lines' })
  harness.ctx.on('workspace-files/presentation', provider)
  const service = harness.endpoint({ maxLines: 2 })
  expect((await service.read(harness.scope, 'text.md', {}, signal())).presentation).toBeUndefined()
  expect((await service.read(harness.scope, 'text.md', { offset: 3 }, signal())).presentation).toBeUndefined()
  expect(provider).not.toHaveBeenCalled()
})

it('drops the suggestion if content changes while the provider is running', async () => {
  const path = join(harness.workspace, 'text.md')
  await writeFile(path, 'original\n')
  let enter!: () => void
  let release!: () => void
  const entered = new Promise<void>((resolve) => { enter = resolve })
  const gate = new Promise<void>((resolve) => { release = resolve })
  harness.ctx.on('workspace-files/presentation', async (_scope, _page, _signal, next) => {
    await next()
    enter()
    await gate
    return 'source-lines'
  })
  const pending = harness.endpoint().read(harness.scope, 'text.md', {}, signal())
  await entered
  await writeFile(path, 'different longer content\n')
  release()
  const result = await pending
  expect(result.text).toBe('original')
  expect(result.presentation).toBeUndefined()
})

it('does not return a hint after the initiating read is cancelled', async () => {
  await writeFile(join(harness.workspace, 'text.md'), 'original\n')
  const controller = new AbortController()
  harness.ctx.on('workspace-files/presentation', async (_scope, _page, _signal, next) => {
    await next()
    controller.abort()
    return 'source-lines'
  })
  await expect(harness.endpoint().read(harness.scope, 'text.md', {}, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
})
