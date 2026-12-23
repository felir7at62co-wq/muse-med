import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { JubianError } from '@deepseek-ai/dsh-jubian'
import { expect, it, onTestFinished, vi } from 'vitest'
import { apply } from '../src/index.ts'
import * as methods from '../src/methods.ts'
import * as native from '../src/native.ts'
import * as intent from '../src/video-intent.ts'

interface Tool {
  name: string
  execute: (args: unknown, exec: unknown) => Promise<unknown>
}

async function fixture(status: 'covered' | 'not_covered' | 'empty' | 'unreadable' | 'missing-key') {
  const root = await mkdtemp(join(tmpdir(), 'preview-address-'))
  const tools: Tool[] = []
  const disposers: (() => void)[] = []
  const effect = (callback: () => unknown) => {
    const dispose = callback()
    if (typeof dispose === 'function') disposers.push(() => { Reflect.apply(dispose, undefined, []) })
  }
  onTestFinished(async () => {
    vi.restoreAllMocks()
    for (const dispose of disposers.reverse()) dispose()
    await rm(root, { recursive: true, force: true })
  })
  const serviceScope = new Context()
  const scope = {
    sessionProjections: { register: async () => ({ stateOf: () => ({}) }) },
    fiber: { assertActive() {} }, on() {}, effect,
    provide: serviceScope.provide.bind(serviceScope), get: serviceScope.get.bind(serviceScope),
  }
  const pending: Promise<void>[] = []
  const ctx = Object.assign(new Context(), {
    plugin() {}, effect, on() {}, get() {},
    inject: (keys: string[], run: (services: typeof scope) => Promise<void>) => {
      if (keys.includes('sessionProjections')) pending.push(run(scope))
    },
    tools: { register: (tool: Tool) => { tools.push(tool) } },
    credentials: { resolve: async () => undefined },
  })
  await apply(ctx, { ledgerRoot: root, workspaceSecrets: false, requireVideoIntent: true })
  await Promise.all(pending)
  const tool = tools.find(candidate => candidate.name === 'jubian_storyboard')!
  const pair = { preview_path: join(root, 'video_tasks', 'preview.json'), idempotency_key: 'fixture-key' }
  const preview: native.FrozenBatchItem['preview'] = {
    version: 1, operation: 'prepare_storyboard_native_video', status: 'prepared', createdAt: new Date().toISOString(),
    scriptId: 91, storyboardId: 12, idempotencyKey: pair.idempotency_key, estimatedSubmissions: 1,
    assetSummary: { count: 0, orderedAssets: [] }, payload: { storyboardName: 'EP02-P1', episodeCount: 2 },
    nextAction: 'submit_video',
  }
  const dispatch = vi.spyOn(methods, 'storyboardMethod').mockImplementation(async (_client, _ledger, args) => ({
    ...preview, ...(args.method === 'generate' ? { canonical_method: 'prepare_video' } : {}),
    preview_path: pair.preview_path, next: 'submit_video',
    ...(status === 'missing-key' ? { idempotencyKey: undefined } : { submission_ref: pair }),
  }))
  const read = vi.spyOn(native, 'readVideoBatchPreviews')
  if (status === 'unreadable') read.mockRejectedValue(new Error('missing'))
  else read.mockResolvedValue(status === 'empty' ? [] : [{ ...pair, preview, beforeTaskIds: [] }])
  const inspect = vi.spyOn(intent, 'assertPaidVideoIntent')
  if (status === 'covered') inspect.mockResolvedValue(undefined)
  else inspect.mockRejectedValue(new JubianError('INVALID_ARGUMENT', 'unmatched'))
  vi.spyOn(intent, 'compoundRepairScopeFeedback').mockReturnValue(undefined)
  const invoke = (method: string) => tool.execute({ method, storyboard_id: 12, project_dir: root },
    { agent: { id: 'fixture', session: { header: {} } }, signal: new AbortController().signal })
  return { invoke, pair, dispatch, read }
}

it.each(['prepare_video', 'generate'])('routes an unmatched %s preview to read-only verification', async (method) => {
  const { invoke, pair, dispatch, read } = await fixture('not_covered')
  const result = await invoke(method)
  const next: unknown = expect.stringContaining('未触发会话审批')
  const nextAction: unknown = expect.stringMatching(/当前项目清单.*当前卡.*原单.*报价.*preview_path.*idempotency_key.*check_video_scope/)
  expect(result).toMatchObject({
    status: 'prepared', submission_ref: pair, video_submission_scope: { status: 'not_covered', storyboard_id: 12 },
    scope_recovery: { layer: 'muse_local', grants_approval: false, approval_policy_decision: 'not_requested',
      project_budget_update: 'not_requested', paid_provider_decision: 'not_requested' },
    next, nextAction,
  })
  expect(result).not.toHaveProperty('put_sent')
  expect(JSON.stringify(result)).not.toContain('submit_video')
  expect(read.mock.calls[0]?.[0]).toEqual([pair])
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it.each(['empty', 'unreadable'] as const)('keeps the saved preview when scope is %s', async (status) => {
  const { invoke, pair, dispatch } = await fixture(status)
  const result = await invoke('prepare_video')
  const nextAction: unknown = expect.stringContaining('check_video_scope')
  expect(result).toMatchObject({ status: 'prepared', submission_ref: pair, video_submission_scope: { status: 'unavailable' },
    scope_recovery: { reason: 'evidence_unavailable', grants_approval: false }, nextAction })
  expect(JSON.stringify(result)).not.toContain('submit_video')
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it('keeps the saved preview without inventing a missing key', async () => {
  const { invoke, read } = await fixture('missing-key')
  const result = await invoke('prepare_video')
  const nextAction: unknown = expect.stringContaining('不猜填')
  expect(result).toMatchObject({ status: 'prepared', video_submission_scope: { status: 'unavailable' }, nextAction })
  expect(read).not.toHaveBeenCalled()
})

it('leaves a covered preview and its original instructions alone', async () => {
  const { invoke } = await fixture('covered')
  const result = await invoke('prepare_video')
  expect(result).toMatchObject({ status: 'prepared', video_submission_scope: { status: 'covered' }, next: 'submit_video' })
  expect(result).not.toHaveProperty('scope_recovery')
})
