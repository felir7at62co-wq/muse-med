import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import { SessionId } from '@deepseek-ai/dsh-session'
import Storage from '@deepseek-ai/dsh-storage'
import * as Domain from '@deepseek-ai/dsh-storage-domain'
import * as Json from '@deepseek-ai/dsh-storage-json'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { it, expect, onTestFinished } from 'vitest'
import { z } from 'zod'
import { openIssuedReceiptLedger } from '../src/issued-receipts.ts'
import { createLocalClipRepairVerifier } from '../src/local-clip-evidence.ts'

it('reopens host-issued clip evidence on disk for another worker and rejects a changed clip, episode or project', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-issued-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const project = join(root, 'project'), other = join(root, 'other')
  await Promise.all([mkdir(project), mkdir(other)])
  const media = { project, episode: '34', original: { path: join(project, 'p1.mp4'), sha256: 'a'.repeat(64) },
    output: { path: join(project, 'trim.mp4'), sha256: 'b'.repeat(64) }, startMs: 400, endMs: 1400, durationSeconds: 1 }
  const signal = new AbortController().signal
  const start = async () => {
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: project })
    expect(await openIssuedReceiptLedger(ctx)).toBeUndefined()
    await ctx.plugin(Storage)
    await ctx.plugin(Json, { root: join(root, 'host') })
    await ctx.plugin(Domain, { backend: 'json', routes: {} })
    const ledger = (await openIssuedReceiptLedger(ctx))!
    return { ctx, ledger, verify: await createLocalClipRepairVerifier(ctx, ledger) }
  }
  const first = await start()
  try {
    const author = first.ctx.sessions.create(SessionId('producer'), { meta: { cwd: project } })
    const callId = ToolCallId('trim-p1')
    author.append('tool/call', { turn: 1, step: 1, callId, name: 'drama_repair_clip', arguments: '{}' })
    author.append('tool/result', { turn: 1, step: 1,
      message: createToolResultMessage({ callId, isError: false, content: [] }),
      meta: { [TOOL_BODY_META_KEY]: media } }, { surfaceOp: 'append' })
    const handoff = first.ctx.sessions.create(SessionId('handoff'), { meta: { cwd: project } })
    expect(() => first.verify(handoff, media, signal)).not.toThrow()
  } finally { await first.ctx.fiber.dispose() }
  const second = await start()
  try {
    const worker = second.ctx.sessions.create(SessionId('new-worker'), { meta: { cwd: project } })
    const outsider = second.ctx.sessions.create(SessionId('other-project'), { meta: { cwd: other } })
    const child = second.ctx.sessions.create(SessionId('subagent'), { meta: { cwd: project, origin: 'subagent' } })
    expect(() => second.verify(worker, media, signal)).not.toThrow()
    for (const scope of [outsider, child, undefined]) expect(() => second.verify(scope, media, signal)).toThrow('SOURCE_LOCAL_CLIP')
    for (const changed of [{ ...media, episode: '35' }, { ...media, output: { ...media.output, sha256: 'd'.repeat(64) } }]) {
      expect(() => second.verify(worker, changed, signal)).toThrow('SOURCE_LOCAL_CLIP')
    }
    const key = process.platform === 'win32' ? media.output.path.toLowerCase() : media.output.path
    expect(second.ledger.read(worker, 'episodeLocalClipRepair', key, z.string())).toBeUndefined()
    second.ledger.record(outsider, 'episodeLocalClipRepair', key, false)
    expect(() => second.verify(worker, media, signal)).not.toThrow()
    second.ledger.record(worker, 'episodeLocalClipRepair', key, false)
    expect(() => second.verify(worker, media, signal)).toThrow('SOURCE_LOCAL_CLIP')
  } finally { await second.ctx.fiber.dispose() }
})
