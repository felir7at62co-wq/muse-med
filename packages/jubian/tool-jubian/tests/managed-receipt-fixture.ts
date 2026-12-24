import { randomUUID } from 'node:crypto'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import { buildNativeVideoPreview } from '@deepseek-ai/dsh-jubian-api'
import { createMessage, createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { generationSessionBindingSchema } from '../src/generation-binding.ts'
import { GenerationWatchStore } from '../src/generation-watch-store.ts'
import { managedVideoReceipt } from '../src/managed-video-receipt.ts'
import { bodyHash } from '../src/write.ts'

/**
 * Seed synthetic, already observed evidence without a client or an actual submission.
 * @param ctx - Test host.
 * @param worker - Assigned native worker.
 * @param directory - Private workspace.
 * @param mode - Terminal status, pending observation or an inconsistent source.
 * @returns The real reader with a local lease double and an isolated ledger.
 */
export async function managedReceiptFixture(ctx: Context, worker: Agent, directory: string, mode: string) {
  const root = await realpath(directory)
  const config = { modelId: 'doubao-seedance-2-0-260128', platformId: 'YU_DIAN', standardId: 11,
    genType: 3, modelGenerationTypeId: 7, videoStandardId: 91, duration: 8, genNum: 1,
    ratio: '9:16', resolution: '720p', prompt: '@[Lead](lead)', materialList: [], backupModelList: [] }
  const url = 'https://example.invalid/fixture.jpg'
  const preview = buildNativeVideoPreview({ createdAt: '2026-10-11T00:00:00Z',
    storyboard: { id: 7, scriptId: 92, episodeId: 13, episodeCount: 2, modelConfig: JSON.stringify(config),
      storyboardMaterialList: [{ assetId: 'lead-id', materialAssetId: 20, fileName: 'Lead', materialKey: 'lead',
        materialType: 'image', materialUrl: url, sortOrder: 1 }] },
    assets: [{ id: 20, scriptId: 92, assetUrl: url, hsAssetId: 'lead-id', hsAssetStatus: 'Active',
      isUsed: 1, official: true, asset_status: 'confirmed' }],
    models: [{ ...config, id: 11, genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: '9:16', resolution: '720p', genNum: 1 }] }] })
  const key = preview.idempotencyKey
  const path = join(root, 'video_tasks', 'fixture.json')
  await mkdir(join(root, 'video_tasks'))
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: mode === 'wrong-project' ? 93 : 92 }))
  await writeFile(path, JSON.stringify(preview))
  const ledger = new JubianLedger({ root: join(root, 'ledger') })
  if (mode !== 'no-record') {
    await ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: key, scriptId: 92,
      videoStoryboardId: 7, requestSha256: bodyHash(preview.payload), videoPreviewPath: path, beforeTaskIds: [] })
    await ledger.settle(key, { outcome: mode === 'unknown' ? 'unknown' : 'accepted',
      httpStatus: 200, applicationCode: 200, responseSha256: null })
  }
  const store = new GenerationWatchStore(join(root, 'watches'))
  const session = worker.session
  const binding = generationSessionBindingSchema.parse({ version: 1, authorityId: randomUUID(), workspaceId: 'workspace',
    workspaceCreatedAt: '2026-11-13T00:00:00.000Z', workspacePath: root, membershipEpoch: randomUUID(),
    sessionId: worker.id, workingDirectory: directory, model: { provider: 'mock', model: 'mock' } })
  const runId = 'b'.repeat(64)
  const pack = { key, previewPath: path, storyboardId: 7 }
  const run = { id: runId, sessionId: worker.id, binding, createdAt: 10, deadlineAt: 100, packs: [pack] }
  await store.claimAndCreate(run)
  const outcome = mode === 'accepted' ? undefined : mode === 'failed' ? { status: 'failed' as const, detail: 'fixture' }
    : { status: 'succeeded' as const, detail: 'fixture', outputs: [{ subtask_id: 4, video_url: url,
      first_result_id: null, parent_result_id: null, resolution: null }] }
  await store.put({ ...run, packs: [{ ...pack, ...(mode === 'no-task' ? {} : { taskId: 21, outcome }) }] })
  const callId = ToolCallId('watch-fixture')
  const args = { method: 'submit_video', preview_path: path, idempotency_key: mode === 'wrong-key' ? 'c'.repeat(64) : key }
  const call = { turn: 2, step: 1, name: 'jubian_storyboard', arguments: JSON.stringify(args), callId }
  session.append('turn/start', { turn: 2 })
  session.append('step/start', { turn: 2, step: 1 })
  session.append('request/header', { reason: 'initial', header: { config: { provider: 'mock', model: 'mock' } } })
  session.append('assistant/message', { turn: 2, step: 1, stream: [], message: createMessage({ role: 'assistant',
    content: [{ type: 'tool-call', id: callId, name: call.name, arguments: call.arguments }],
    source: { kind: 'model', provider: 'mock', model: 'mock' } }) }, { surfaceOp: 'append' })
  session.append('tool/call', call)
  session.append('tool/result', { turn: 2, step: 1, message: createToolResultMessage({ callId, isError: false,
    content: [{ type: 'text', text: 'offline' }] }), meta: { [TOOL_BODY_META_KEY]: {
    generationWatchId: runId, binding: { ...binding, model: { provider: 'mock', model: 'mock' } }, submission: args,
  } } }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 2, step: 1 })
  session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  const read = managedVideoReceipt(ctx.sessionPersistence, {
    acquire: async (agent, selected, signal) => mode === 'no-owner' || agent !== worker || selected.sessionId !== worker.id
      ? undefined : { signal, assertCurrent() {}, release() {} },
  }, store, ledger)
  return { read, ledger }
}
