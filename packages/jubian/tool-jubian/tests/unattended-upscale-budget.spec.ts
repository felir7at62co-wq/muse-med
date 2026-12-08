import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import type { JubianLedger } from '@deepseek-ai/dsh-jubian'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { GenerationWatchStore } from '../src/generation-watch-store.ts'
import * as native from '../src/native.ts'
import { separateUpscaleCents, unattendedUpscaleAllowance } from '../src/unattended-upscale-budget.ts'
import { paidVideoIntent } from '../src/video-intent.ts'
import { bodyHash } from '../src/write.ts'

it('only reads an explicit, separate yuan cap in the original episode request', () => {
  const text = '视频生成和返工累计最多100元，转高清另列最多7.50元；超过各自上限，保留成果并报告。'
  expect(separateUpscaleCents(text)).toBe(750)
  for (const unapproved of [
    '视频与高清一起最多100元。', '转高清另列最多7.50美元。', '例如转高清另列最多7.50元。',
    '要不要转高清另列最多7.50元？', '转高清另列最多7.50元，高清预算后来改成1元。',
  ]) expect(separateUpscaleCents(unapproved)).toBeUndefined()
})

it('registers only the original worker’s complete, accepted watch while its exact instructions are current', async () => {
  const directory = realpathSync(tmpdir())
  const sessionId = SessionId('unattended-hd-ep17')
  const session = Session.create(sessionId, [], { ...Session.create(sessionId).header, cwd: directory })
  const user = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text',
    text: '请从主会话派发一个无人值守制作任务，把《样例剧》第17集从定稿做到可交付。'
      + '剧变项目7241。只做第17集。视频生成和返工累计最多100元，转高清另列最多7.50元。' }] })
  const event = session.append('user/message', user, { surfaceOp: 'append' })
  const state = paidVideoIntent.apply(paidVideoIntent.init(session.header, SessionLogOffset(0)), event)
  const worker = { id: sessionId, session, inbox: { nextStep: [], nextTurn: [] } } as unknown as Agent
  let running = true
  const context = { get: () => ({ isUnattendedProduction: (agent: Agent) => agent === worker && running }) } as unknown as Context
  const payload = { episodeId: 181721, storyboardName: 'EP17-P1' }
  const path = join(directory, 'original-preview.json')
  const watch = { id: 'original-watch', sessionId, binding: { workingDirectory: directory },
    packs: [{ taskId: 1167821, key: 'key1', previewPath: path }] }
  const watches = { listAll: async () => [watch], isRetired: async () => false } as unknown as GenerationWatchStore
  const accepted = { method: 'storyboard_native_submit', outcome: 'accepted', script_id: 7241, quote_unit: 'CNY',
    quoted_amount: '4.80', request_sha256: bodyHash(payload) }
  const ledger = { find: async () => accepted } as unknown as JubianLedger
  const read = vi.spyOn(native, 'readVideoBatchPreviews').mockResolvedValue([{
    idempotency_key: 'key1', preview_path: path, preview: { payload, idempotencyKey: 'key1', scriptId: 7241, storyboardId: 1 },
  }] as unknown as Awaited<ReturnType<typeof native.readVideoBatchPreviews>>)
  const target = vi.spyOn(native, 'paymentTarget').mockReturnValue({ projectDir: directory, scriptId: 7241, episode: 17 })
  onTestFinished(() => { read.mockRestore(); target.mockRestore() })
  const decide = (orders = [1167821], cents = 750) => unattendedUpscaleAllowance(context, worker, () => state,
    watches, ledger, directory, 7241, cents, orders, new AbortController().signal)
  const allowance = await decide()
  expect(allowance?.episodeId).toBe(181721)
  expect(allowance?.authorization.reference).toBe(sessionId + '/' + user.id)
  await expect(decide([1167821, 1167822])).rejects.toThrow('完整原视频订单')
  await expect(decide([1167821], 751)).resolves.toBeUndefined()
  accepted.outcome = 'unknown'
  await expect(decide()).rejects.toThrow('完整原视频订单')
  running = false
  expect(() => allowance?.assertCurrent()).toThrow('授权已变化')
  await expect(decide()).resolves.toBeUndefined()
})
