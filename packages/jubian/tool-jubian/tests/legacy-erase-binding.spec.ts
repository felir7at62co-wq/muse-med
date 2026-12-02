/** An upgrade may find a gateway binding even when the old release had no source-scoped receipt. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { expect, it, onTestFinished, vi } from 'vitest'
import { checkLegacyGatewayErasure } from '../src/legacy-erase-binding.ts'
import type { MediaPostprocessClient } from '../src/mediakit.ts'
import { storyboardMethod } from '../src/methods.ts'

const originalKey = 'ep-02-gateway', oldJob = 'c'.repeat(64), digest = 'sha256:' + 'd'.repeat(64)
const hash = (key: string) => createHash('sha256').update(key).digest('hex')

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'jubian-legacy-gateway-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'media-postprocess')
  await mkdir(directory)
  const bind = (key: string, jobKey: string, taskId = 42, stage = 'erase_subtitle') =>
    writeFile(join(directory, hash(key) + '.json'), JSON.stringify({ stage, taskId, jobKey, requestDigest: digest }))
  await bind(originalKey, oldJob)
  const ledger = new JubianLedger({ root })
  const reserve = (idempotencyKey: string) => ledger.begin({ method: 'erase_subtitle', idempotencyKey, requestSha256: digest })
  await reserve('muse-mediakit-' + hash(originalKey))
  const gateway = { previewMediaPostprocess: vi.fn(), submitMediaPostprocess: vi.fn(), claimMediaPostprocessFallback: vi.fn(),
    statusMediaPostprocess: vi.fn<MediaPostprocessClient['statusMediaPostprocess']>() }
  return { root, directory, ledger, reserve, bind, gateway }
}

it('recovers the old 18-second job after restart under either key without a second submission', async () => {
  const f = await fixture(), transport = vi.fn<typeof fetch>()
  const client = new JubianClient({ baseUrl: 'https://history.invalid', credential: async () => 'offline', fetch: transport })
  const run = (key: string) => storyboardMethod(client, new JubianLedger({ root: f.root }), {
    method: 'erase_subtitle', task_id: 42, idempotency_key: key, video_width: 1080, video_height: 1920,
  }, { postprocess: f.gateway, defaultErasureRouting: true })
  f.gateway.statusMediaPostprocess.mockResolvedValue({ state: 'pending' })
  await expect(run('replacement')).rejects.toThrow(oldJob)
  await expect(run(originalKey)).resolves.toMatchObject({ processing_job_key: oldJob, status: 'pending', replayed: true })
  expect(f.gateway.statusMediaPostprocess.mock.calls.map(([job]) => job)).toEqual([oldJob, oldJob])
  expect(transport).not.toHaveBeenCalled()
  expect(f.gateway.submitMediaPostprocess).not.toHaveBeenCalled()
})

it('checks all older erasures of the affected source and skips unrelated jobs and later scans', async () => {
  const f = await fixture(), pending = 'e'.repeat(64)
  await f.bind('second', pending)
  await f.bind('upscale', 'a'.repeat(64), 81, 'upscale')
  await writeFile(join(f.directory, 'unrelated.json'), 'not a binding')
  f.gateway.statusMediaPostprocess.mockImplementation(async job => ({ state: job === oldJob ? 'failed' : 'pending' }))
  const signal = new AbortController().signal
  await expect(Promise.all([81, 82].map(id => checkLegacyGatewayErasure(f.ledger, f.gateway, id, 'fresh', undefined, signal))))
    .resolves.toEqual([false, false])
  await writeFile(join(f.directory, hash('newer-file') + '.json'), '{not part of the earlier version')
  await expect(checkLegacyGatewayErasure(f.ledger, f.gateway, 42, 'fresh')).rejects.toThrow(pending)
  f.gateway.statusMediaPostprocess.mockResolvedValue({ state: 'failed' })
  await expect(checkLegacyGatewayErasure(f.ledger, f.gateway, 42, 'fresh')).resolves.toBe(true)
  await expect(checkLegacyGatewayErasure(f.ledger, f.gateway, 42, 'fresh', 'volcengine-mediakit')).rejects.toThrow('原单')
  f.gateway.statusMediaPostprocess.mockResolvedValue({ state: 'completed', videoUrl: 'https://media.test/result',
    downloadOrigin: 'https://media.test' })
  await expect(checkLegacyGatewayErasure(f.ledger, f.gateway, 42, 'fresh')).rejects.toThrow('原单')
  await expect(checkLegacyGatewayErasure(f.ledger, f.gateway, 42, 'fresh', 'quzimuToB')).resolves.toBe(true)
})

it('preserves an existing secondary reservation, an offline account and an unreadable index', async () => {
  const f = await fixture()
  await expect(checkLegacyGatewayErasure(f.ledger, undefined, 42, 'fresh')).rejects.toThrow(oldJob)
  await f.reserve('muse-mediakit-backup-' + oldJob)
  await expect(checkLegacyGatewayErasure(f.ledger, f.gateway, 42, 'fresh')).rejects.toThrow(oldJob)
  expect(f.gateway.statusMediaPostprocess).not.toHaveBeenCalled()
  const path = join(f.root, 'subtitle-erasure', 'legacy', '42.json')
  await rm(path)
  await mkdir(path)
  await expect(checkLegacyGatewayErasure(f.ledger, f.gateway, 42, 'fresh')).rejects.toMatchObject({ code: 'EISDIR' })
})
