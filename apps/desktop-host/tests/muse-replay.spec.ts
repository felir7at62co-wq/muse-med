/** Real CLI turns, Session persistence and in-memory provider, with controlled tool outcomes. */
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { expect, it, vi } from 'vitest'
import { MockAdapter } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import { replayMuse } from '../src/muse-replay.ts'
import { museSessionFixture } from './muse-session-fixture.ts'

const route = { provider: 'muse-replay', model: 'local' }

async function fixture(outcome: 'ok' | 'missing' | 'wrong-bytes' | 'no-file' | 'bad-read' | 'denied' = 'ok') {
  const { ctx, cwd, preset, saveDefaultModelSelection } = await museSessionFixture('workspace-write', route)
  const abort = new AbortController()
  const request = { cwd, preset, signal: abort.signal }
  const opened: string[] = []
  const operations: string[] = []
  ctx.on('agent/created', ({ agent }) => { opened.push(agent.id) })
  if (outcome !== 'missing') {
    ctx.effect(() => ctx.tools.register(defineContentToolFixture({
      name: 'write', description: 'Create one test artifact.',
      parameters: { file_path: { type: 'string', required: true }, content: { type: 'string', required: true } },
      execute: async ({ file_path: file, content }) => {
        operations.push('write')
        if (outcome === 'denied') throw new Error('private tool error')
        if (outcome !== 'no-file') {
          const value = outcome === 'wrong-bytes' ? content.replace('Muse', 'Fail') : content
          await writeFile(join(cwd, file), value, { flag: 'wx' })
        }
        return [{ type: 'text', text: 'Created file' }]
      },
    })))
  }
  ctx.effect(() => ctx.tools.register(defineContentToolFixture({
    name: 'read', description: 'Return the artifact with its line number.',
    parameters: { file_path: { type: 'string', required: true } },
    execute: async ({ file_path: file }) => {
      operations.push('read')
      const content = outcome === 'bad-read' ? 'wrong content' : await readFile(join(cwd, file), 'utf8')
      return [{ type: 'text', text: `1: ${content}` }]
    },
  })))
  return { ctx, request, abort, opened, operations, saveDefaultModelSelection }
}

it('reopens the same CLI Session, verifies tool execution and bytes, and removes its only route', async () => {
  const { ctx, request, opened, operations, saveDefaultModelSelection } = await fixture()
  const result = await replayMuse(ctx, request)
  expect(result).toMatchObject({
    ok: true, data: { offline: true, requests: 4, checks: { write: true, artifact: true, resumed: true, read: true } },
  })
  expect(opened).toHaveLength(2)
  expect(opened[1]).toBe(opened[0])
  expect(operations).toEqual(['write', 'read'])
  const files = (await readdir(request.cwd)).filter(file => /^muse-.*\.txt$/u.test(file))
  expect(files).toHaveLength(1)
  const bytes = await readFile(join(request.cwd, files[0]!))
  expect(result.data).toMatchObject({ bytes: bytes.length })
  expect(JSON.stringify(result)).not.toContain(bytes.toString())
  expect(JSON.stringify(result)).not.toContain(request.cwd)
  expect(ctx.llm.listProviders()).toEqual([])
  expect(ctx.agents.list()).toEqual([])
  expect(saveDefaultModelSelection).not.toHaveBeenCalled()
})

it.each([
  ['missing', 'MUSE_REPLAY_WRITE', []],
  ['denied', 'MUSE_REPLAY_WRITE', ['write']],
  ['no-file', 'MUSE_REPLAY_ARTIFACT', ['write']],
  ['wrong-bytes', 'MUSE_REPLAY_ARTIFACT', ['write']],
  ['bad-read', 'MUSE_REPLAY_READ', ['write', 'read']],
] as const)('stops on %s without retrying or exposing tool errors', async (outcome, code, expected) => {
  const { ctx, request, operations } = await fixture(outcome)
  const result = await replayMuse(ctx, request)
  expect(result).toMatchObject({ ok: false, data: { code } })
  expect(JSON.stringify(result)).not.toContain('private tool error')
  expect(operations).toEqual(expected)
  expect(ctx.llm.listProviders()).toEqual([])
})

it('refuses a non-isolated provider before catalog discovery and leaves that provider untouched', async () => {
  const { ctx, request, opened } = await fixture()
  const adapter = new MockAdapter([])
  const listModels = vi.spyOn(adapter, 'listModels')
  ctx.effect(() => ctx.llm.registerAdapter(['another'], adapter))
  const result = await replayMuse(ctx, request)
  expect(result).toMatchObject({ ok: false, data: { code: 'MUSE_REPLAY_ISOLATION', requests: 0 } })
  expect(opened).toEqual([])
  expect(listModels).not.toHaveBeenCalled()
  expect(adapter.requests).toEqual([])
  expect(ctx.llm.listProviders().map(item => item.id)).toEqual(['another'])
})

it('honors cancellation before any model route or Session is started', async () => {
  const { ctx, request, abort, opened } = await fixture()
  abort.abort()
  expect(await replayMuse(ctx, request)).toMatchObject({
    ok: false, data: { code: 'MUSE_REPLAY_CANCELLED', requests: 0 },
  })
  expect(opened).toEqual([])
  expect(ctx.llm.listProviders()).toEqual([])
})

it('keeps a verified artifact separate from a failed reopen and suppresses private details', async () => {
  const { ctx, request, operations } = await fixture()
  let attempts = 0
  ctx.on('agent/created', () => {
    if (++attempts === 2) throw new Error('private restore error')
  })
  const result = await replayMuse(ctx, request)
  expect(result).toMatchObject({
    ok: false, data: {
      code: 'MUSE_REPLAY_HISTORY', requests: 2,
      checks: { write: true, artifact: true, resumed: false, read: false },
    },
  })
  expect(JSON.stringify(result)).not.toContain('private restore error')
  expect(operations).toEqual(['write'])
  expect(ctx.llm.listProviders()).toEqual([])
})

it('stops a running turn when cancelled after writing, without reopening the Session', async () => {
  const { ctx, request, abort, operations, opened } = await fixture()
  ctx.on('session/event', (_session, event) => {
    if (event.type === 'tool/result') abort.abort()
  })
  expect(await replayMuse(ctx, request)).toMatchObject({ ok: false, data: { code: 'MUSE_REPLAY_CANCELLED' } })
  expect(opened).toHaveLength(1)
  expect(operations).toEqual(['write'])
  expect(ctx.llm.listProviders()).toEqual([])
})
