/** Reconcile cross-provider attempts for one source while other packages keep working. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { expect, it, onTestFinished, vi } from 'vitest'
import { withEraseAttempt, type RememberEraseAttempt } from '../src/erase-attempt.ts'
import type { MediaPostprocessClient } from '../src/mediakit.ts'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'erase-source-scope-')), ledger = new JubianLedger({ root })
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  let jobStatus = 'running'
  const client = new JubianClient({ baseUrl: 'https://replay.invalid', credential: async () => 'offline',
    fetch: async (input) => {
      expect(new URL(input instanceof Request ? input.url : input.toString()).pathname).toBe('/admin/aigc/video/task/1079327')
      return new Response(JSON.stringify({ code: 200, data: { id: 1079327, taskType: 10, taskStatus: jobStatus } }))
    } })
  const gateway = { previewMediaPostprocess: vi.fn(), submitMediaPostprocess: vi.fn(), claimMediaPostprocessFallback: vi.fn(),
    statusMediaPostprocess: vi.fn<MediaPostprocessClient['statusMediaPostprocess']>() }
  const run = (key: string, model: string, action: (save: RememberEraseAttempt, job: number | undefined) => Promise<unknown>,
    task = 1078535, signal?: AbortSignal, offline = false) =>
    withEraseAttempt(ledger, client, offline ? undefined : gateway, task, key, model, action, signal)
  return { root, ledger, run, gateway, failJubian: () => { jobStatus = 'failed' } }
}

const missingRegionResponse = 'sha256:5cd4258e62775637c09b62795c4b19673378764163a2e763f9a69e716baad7d2'

it('recovers an old no-job attempt only from the exact settled provider rejection', async () => {
  const f = await fixture(), next = vi.fn(async () => 'eligible')
  await f.run('older', 'ark', async (save) => { await save({ model: 'ark', jubianJob: 1079327 }) })
  f.failJubian()
  await f.run('legacy-key', 'erase-video-subtitle-pro', async (save) => { await save({ model: 'erase-video-subtitle-pro' }) })
  await f.ledger.begin({ idempotencyKey: 'legacy-key', method: 'erase_subtitle', requestSha256: 'sha256:' + 'a'.repeat(64) })
  await expect(f.run('next', 'yudian', next)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  await f.ledger.settle('legacy-key', { outcome: 'unknown', httpStatus: 200, applicationCode: 500, responseSha256: missingRegionResponse })
  await expect(f.run('next', 'ark', next)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  await expect(f.run('next', 'erase-video-subtitle-pro', next)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  await expect(f.run('next', 'yudian', next)).resolves.toBe('eligible')
  expect(next).toHaveBeenCalledTimes(1)
})

it.each([
  { outcome: 'unknown' as const, httpStatus: 500, applicationCode: 500, responseSha256: missingRegionResponse },
  { outcome: 'unknown' as const, httpStatus: 200, applicationCode: null, responseSha256: missingRegionResponse },
  { outcome: 'unknown' as const, httpStatus: 200, applicationCode: 500, responseSha256: 'sha256:' + 'b'.repeat(64) },
  { outcome: 'accepted' as const, httpStatus: 200, applicationCode: 500, responseSha256: missingRegionResponse },
])('keeps a conflicting or ambiguous response unresolved (%j)', async (settlement) => {
  const f = await fixture(), next = vi.fn(async () => 'should not send')
  await f.run('legacy-key', 'ark', async (save) => { await save({ model: 'ark' }) })
  await f.ledger.begin({ idempotencyKey: 'legacy-key', method: 'erase_subtitle', requestSha256: 'sha256:' + 'a'.repeat(64) })
  await f.ledger.settle('legacy-key', settlement)
  await expect(f.run('next', 'yudian', next)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(next).not.toHaveBeenCalled()
})

it('does not trust a rejection receipt with a conflicting response digest or a gateway fallback binding', async () => {
  const f = await fixture(), next = vi.fn(async () => 'should not send')
  await f.ledger.begin({ idempotencyKey: 'legacy-key', method: 'erase_subtitle', requestSha256: 'sha256:' + 'a'.repeat(64) })
  await f.ledger.settle('legacy-key', { outcome: 'unknown', httpStatus: 200, applicationCode: 500, responseSha256: missingRegionResponse })
  for (const evidence of [{ rejectedResponseSha256: 'sha256:' + 'b'.repeat(64) }, { fallback: true }]) {
    await f.run('legacy-key', 'ark', async (save) => { await save({ model: 'ark', ...evidence }) })
    await expect(f.run('next', 'yudian', next)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  }
  expect(next).not.toHaveBeenCalled()
})

it('holds only the affected package when two workers choose different keys before acceptance is known', async () => {
  const f = await fixture(), begun = Promise.withResolvers<boolean>(), finish = Promise.withResolvers<boolean>()
  const first = f.run('first', 'ark', async (save) => {
    await save({ model: 'ark' })
    begun.resolve(true)
    await finish.promise
  })
  await begun.promise
  const next = vi.fn(async () => 'sent')
  const pending = expect(f.run('second', 'yudian', next)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  await expect(f.run('other-package', 'ark', next, 1078565)).resolves.toBe('sent')
  finish.resolve(true)
  await first
  await pending
  expect(next).toHaveBeenCalledTimes(1)
})

it('checks the actual secondary operation and allows a distinct route after terminal failure', async () => {
  const f = await fixture(), next = vi.fn(async () => 'sent'), signal = new AbortController().signal
  await f.run('original', 'ark', async (save) => { await save({ model: 'ark', fallback: true, jubianJob: 1079327 }) })
  await expect(f.run('other', 'yudian', next)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  await f.run('original', 'ark', async (_save, job) => { expect(job).toBe(1079327) })
  f.failJubian()
  for (const model of ['ark', 'volcengine-mediakit']) {
    await expect(f.run('other', model, next, 1078535, signal)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  }
  await expect(f.run('other', 'yudian', next, 1078535, signal)).resolves.toBe('sent')
  await f.run('other', 'yudian', async (save) => { await save({ model: 'yudian', jubianJob: 1079327 }) })
  await expect(f.run('third', 'volcengine-mediakit', next)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  await expect(f.run('third', 'ark', next)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(next).toHaveBeenCalledTimes(1)
})

it('reconciles the original gateway job without resubmitting it or treating a rejection as a fallback grant', async () => {
  const f = await fixture(), job = 'd'.repeat(64), next = vi.fn(async () => 'sent')
  await f.run('first', 'volcengine-mediakit', async (save) => { await save({ model: 'volcengine-mediakit', gatewayJob: job }) })
  await expect(f.run('second', 'yudian', next, 1078535, undefined, true)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  for (const state of ['rejected', 'unknown', 'pending', 'not_found'] as const) {
    f.gateway.statusMediaPostprocess.mockResolvedValueOnce({ state })
    await expect(f.run('second', 'yudian', next)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  }
  f.gateway.statusMediaPostprocess.mockResolvedValueOnce({ state: 'completed', videoUrl: 'https://offline.invalid/job.mp4',
    downloadOrigin: 'https://offline.invalid' }).mockResolvedValueOnce({ state: 'failed' })
  await expect(f.run('second', 'volcengine-mediakit', next)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  await expect(f.run('second', 'yudian', next)).resolves.toBe('sent')
  expect(f.gateway.submitMediaPostprocess).not.toHaveBeenCalled()
  expect(f.gateway.claimMediaPostprocessFallback).not.toHaveBeenCalled()
  expect(next).toHaveBeenCalledTimes(1)
})

it('does not replace a malformed private receipt with a new submission', async () => {
  const f = await fixture(), next = vi.fn(async () => 'sent')
  for (const task of [0, NaN]) await expect(f.run('first', 'ark', next, task)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  await f.run('first', 'ark', async (save) => { await save({ model: 'ark' }) })
  await writeFile(join(f.root, 'subtitle-erasure', '1078535.json'), '{broken')
  await expect(f.run('second', 'yudian', next)).rejects.toThrow()
  expect(next).not.toHaveBeenCalled()
})
