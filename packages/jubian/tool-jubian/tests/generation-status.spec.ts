/** `jubianGenerationStatus`: package states read from generation watch records, without any provider request. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import { JubianGenerationStatus } from '../src/generation-status.ts'
import { GenerationWatchStore, type GenerationWatchRun } from '../src/generation-watch-store.ts'
import * as Jubian from '../src/index.ts'

const hex = (seed: string): string => createHash('sha256').update(seed).digest('hex')

async function folder(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  return root
}

/** Write one checkpoint as the watch runtime would, dated `at` seconds after the epoch. */
async function record(root: string, run: Omit<GenerationWatchRun, 'sessionId' | 'deadlineAt'>, at: number): Promise<void> {
  await mkdir(root, { recursive: true })
  const path = join(root, `${run.id}.json`)
  await writeFile(path, `${JSON.stringify({ ...run, sessionId: 'session-1', deadlineAt: run.createdAt + 1000 })}\n`)
  await utimes(path, at, at)
}

const preview = (project: string, storyboard: number, key: string): string =>
  join(project, 'video_tasks', `storyboard-${storyboard}-${key.slice(0, 12)}.storyboard-native.prepared.json`)

const output = { subtask_id: 9, video_url: 'https://cdn.invalid/9.mp4', first_result_id: null, parent_result_id: null, resolution: '720p' }

async function service(root: string): Promise<JubianGenerationStatus> {
  const ctx = new Context()
  const fiber = ctx.plugin(JubianGenerationStatus, { root })
  await fiber
  onTestFinished(async () => { await fiber.dispose() })
  return ctx.get('jubianGenerationStatus') as JubianGenerationStatus
}

it('reports each recorded state of a project, newest first, without touching the network', async () => {
  const root = await folder('jubian-status-'), project = await folder('jubian-status-project-')
  const other = join(project, 'elsewhere')
  const [queued, generating, done, failed, refused, expired, held, foreign] = [hex('q'), hex('g'), hex('d'), hex('f'), hex('r'), hex('e'), hex('h'), hex('x')]
  const fetch = vi.spyOn(globalThis, 'fetch')
  onTestFinished(() => { fetch.mockRestore() })
  await mkdir(join(project, 'video_tasks'))
  await record(root, { id: hex('run-1'), createdAt: 1, packs: [
    { key: queued, previewPath: preview(project, 11, queued) },
    { key: generating, previewPath: preview(project, 12, generating), taskId: 501 },
    { key: done, previewPath: preview(project, 13, done), taskId: 502, outcome: { status: 'succeeded', detail: 'ok', outputs: [output] } },
    { key: failed, previewPath: preview(project, 14, failed), taskId: 503, outcome: { status: 'failed', detail: 'Provider task failed' } },
    { key: refused, previewPath: preview(project, 17, refused), taskId: 505,
      outcome: { status: 'failed', detail: 'provider child 9 failed (content_refused)', reason: 'content_refused' } },
    { key: expired, previewPath: preview(project, 15, expired), outcome: { status: 'unverified', detail: 'Observation expired' } },
  ] }, 100)
  await record(root, { id: hex('run-2'), createdAt: 2, reviewRequired: true,
    packs: [{ key: held, previewPath: preview(project, 16, held), taskId: 504, storyboardId: 61 }] }, 200)
  await record(root, { id: hex('run-3'), createdAt: 3, packs: [{ key: foreign, previewPath: preview(other, 11, foreign) }] }, 300)

  const status = await service(root)
  expect(await status.read({ projectDir: project })).toEqual({ unreadable: 0, packages: [
    { key: held, storyboardId: 61, taskId: 504, state: 'unconfirmed', updatedAt: 200_000,
      reason: 'The watch record is held for review; reconcile the original key before anything else.' },
    ...[
      { key: queued, storyboardId: 11, taskId: null, state: 'queued' },
      { key: generating, storyboardId: 12, taskId: 501, state: 'generating' },
      { key: done, storyboardId: 13, taskId: 502, state: 'done' },
      { key: failed, storyboardId: 14, taskId: 503, state: 'failed', reasonCode: 'provider_failure',
        reason: '剧变报告生成失败，没有给出可以归类的原因；先在剧变任务记录里核对，再决定是否重提。' },
      { key: refused, storyboardId: 17, taskId: 505, state: 'failed', reasonCode: 'content_refused',
        reason: '剧变的安全审核拒绝了这条内容；改写提示词或换参考图后再提交，不要原样重提。' },
      { key: expired, storyboardId: 15, taskId: null, state: 'unconfirmed', reason: 'Observation expired' },
    ].sort((left, right) => left.key.localeCompare(right.key)).map(pack => ({ ...pack, updatedAt: 100_000 })),
  ] })
  expect(fetch).not.toHaveBeenCalled()
})

it('leaves out a record that gives a failure class to an outcome that did not fail', async () => {
  const root = await folder('jubian-status-'), project = await folder('jubian-status-project-')
  const key = hex('c')
  await record(root, { id: hex('classed'), createdAt: 1, packs: [{ key, previewPath: preview(project, 31, key),
    outcome: { status: 'unverified', detail: 'Observation expired', reason: 'content_refused' } }] }, 100)
  expect(await (await service(root)).read({ keys: [key] })).toEqual({ packages: [], unreadable: 1 })
})

it('filters by storyboard and key together, follows a key into its later run, and counts unreadable records', async () => {
  const root = await folder('jubian-status-'), project = await folder('jubian-status-project-')
  const key = hex('k'), sibling = hex('s')
  await record(root, { id: hex('first'), createdAt: 5, packs: [
    { key, previewPath: preview(project, 21, key), outcome: { status: 'unverified', detail: 'Preflight finished before any paid video request was sent' } },
    { key: sibling, previewPath: preview(project, 22, sibling) },
  ] }, 500)
  await record(root, { id: hex('second'), createdAt: 6, packs: [{ key, previewPath: preview(project, 21, key), taskId: 77 }] }, 400)
  await writeFile(join(root, `${hex('broken')}.json`), '{')
  await mkdir(join(root, `${hex('folder')}.json`))
  await writeFile(join(root, 'ownership.v2.json'), '{}')

  const status = await service(root)
  expect(await status.read({ storyboardIds: [21] })).toEqual({ unreadable: 2,
    packages: [{ key, storyboardId: 21, taskId: 77, state: 'generating', updatedAt: 400_000 }] })
  expect((await status.read({ storyboardIds: [21, 22], keys: [sibling] })).packages.map(pack => pack.key)).toEqual([sibling])
  expect((await status.read({ keys: [hex('none')] })).packages).toEqual([])
})

it('keeps the record of the same run that was written last, and names no storyboard it cannot read', async () => {
  const root = await folder('jubian-status-'), project = await folder('jubian-status-project-')
  const key = hex('same')
  await record(root, { id: hex('a'), createdAt: 7, packs: [{ key, previewPath: join(project, 'video_tasks', 'odd.json') }] }, 900)
  await record(root, { id: hex('b'), createdAt: 7, packs: [{ key, previewPath: join(project, 'video_tasks', 'odd.json'), taskId: 3 }] }, 800)
  const status = await service(root)
  expect((await status.read({ projectDir: project })).packages).toEqual([
    { key, storyboardId: null, taskId: null, state: 'queued', updatedAt: 900_000 }])
  expect((await status.read({ storyboardIds: [1] })).packages).toEqual([])
})

it('matches a project reached through a link to the folder the records name', async () => {
  const root = await folder('jubian-status-'), base = await folder('jubian-status-link-')
  const project = join(base, 'real'), link = join(base, 'link'), key = hex('l')
  await mkdir(project)
  await symlink(project, link, 'dir')
  await record(root, { id: hex('l-run'), createdAt: 1, packs: [{ key, previewPath: preview(project, 31, key) }] }, 10)
  const status = await service(root)
  expect((await status.read({ projectDir: link })).packages.map(pack => pack.key)).toEqual([key])
  expect((await status.read({ projectDir: join(base, 'missing') })).packages).toEqual([])
})

it('counts a record that disappears while it is read as unreadable', async () => {
  const root = await folder('jubian-status-'), project = await folder('jubian-status-project-'), key = hex('gone')
  await record(root, { id: hex('gone-run'), createdAt: 1, packs: [{ key, previewPath: preview(project, 51, key) }] }, 10)
  const load = vi.spyOn(GenerationWatchStore.prototype, 'load').mockResolvedValueOnce(undefined)
  onTestFinished(() => { load.mockRestore() })
  expect(await (await service(root)).read({ keys: [key] })).toEqual({ packages: [], unreadable: 1 })
})

it('reads an absent watch folder as no packages', async () => {
  const status = await service(join(await folder('jubian-status-'), 'never-written'))
  expect(await status.read({ keys: [hex('k')] })).toEqual({ packages: [], unreadable: 0 })
})

it('refuses a query without a usable filter before reading anything', async () => {
  const status = await service(await folder('jubian-status-'))
  await expect(status.read({})).rejects.toThrow('Name projectDir, storyboardIds or keys')
  await expect(status.read({ projectDir: 'relative/project' })).rejects.toThrow('projectDir must be an absolute path')
  await expect(status.read({ storyboardIds: [0] })).rejects.toThrow('storyboardIds must be positive integers')
  await expect(status.read({ keys: ['short'] })).rejects.toThrow('keys must be 64-character lowercase hex idempotency keys')
})

it('stops when the caller aborts', async () => {
  const status = await service(await folder('jubian-status-'))
  const controller = new AbortController()
  controller.abort(new Error('stopped'))
  await expect(status.read({ keys: [hex('k')] }, controller.signal)).rejects.toThrow('stopped')
})

it('leaves the context when its plugin is disposed', async () => {
  const ctx = new Context()
  const fiber = ctx.plugin(JubianGenerationStatus, { root: await folder('jubian-status-') })
  await fiber
  expect(ctx.get('jubianGenerationStatus')).toBeInstanceOf(JubianGenerationStatus)
  await fiber.dispose()
  expect(ctx.get('jubianGenerationStatus')).toBeUndefined()
})

it('is provided by the tool-jubian row of a real composition from its configured watch folder', async () => {
  const root = await folder('jubian-status-loader-'), project = await folder('jubian-status-project-')
  const watches = join(root, 'watches'), key = hex('loader')
  await record(watches, { id: hex('loader-run'), createdAt: 1,
    packs: [{ key, previewPath: preview(project, 41, key), taskId: 8 }] }, 50)
  const { ctx } = await configurationFixture({
    rows: [
      { id: 'tool-executor-native', name: 'cordis:native-executor' },
      { id: 'system-prompt', name: 'cordis:prompt' },
      { id: 'tools', name: 'cordis:tools' },
      { id: 'credentials', name: 'cordis:credentials', config: {} },
      { id: 'tool-jubian', name: 'cordis:jubian',
        config: { ledgerRoot: join(root, 'ledger'), generationWatchRoot: watches, workspaceSecrets: false } },
    ],
    builtins: { 'native-executor': NativeToolExecutor, prompt: SystemPrompt, tools: Tools, credentials: MemoryCredentials, jubian: Jubian },
  })
  const status = ctx.get('jubianGenerationStatus')
  expect(await status?.read({ projectDir: project })).toEqual({ unreadable: 0,
    packages: [{ key, storyboardId: 41, taskId: 8, state: 'generating', updatedAt: 50_000 }] })
})
