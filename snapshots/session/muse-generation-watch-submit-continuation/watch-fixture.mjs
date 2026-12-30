/** Real native watcher ownership and one original-key submission under a queued completion notice. */
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { importSnapshotPackage } from '../muse-fixture-import.mjs'
const { JubianLedger } = await importSnapshotPackage('@deepseek-ai/dsh-jubian',
  new URL('../../../packages/jubian/tool-jubian/package.json', import.meta.url))
export const name = 'generation-watch-submit-fixture'
export const inject = ['tools', 'llm', 'agents', 'workspaceRegistry', 'sessionController', 'generationWorkspaceAuthority']
const selection = { provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'high' }
const originalChatModel = 'deepseek-v4-flash'
const image = 'https://jubian-aigc.tos-cn-beijing.volces.com/fixture/existing.png'
const video = 'https://jubian-aigc.tos-cn-beijing.volces.com/fixture/completed.mp4'
const material = { assetId: 'asset-existing', materialAssetId: 11, fileName: 'Existing CG actor', materialKey: 'lead',
  materialType: 'image', materialUrl: image, sortOrder: 1, official: true, asset_status: 'confirmed' }
const model = { standardId: 61, modelId: 'doubao-seedance-2-5-260628', platformId: 'FANG_ZHOU', genType: 3,
  modelGenerationTypeId: 71, videoStandardId: 337, duration: 30, ratio: '16:9', resolution: '480p', genNum: 1,
  prompt: '@[Existing CG actor](lead)', materialList: [material], backupModelList: [] }
const board = { id: 916953, scriptId: 2708, episodeId: 9, isGenerate: 1, storyboardName: 'Offline horizontal test',
  modelConfig: JSON.stringify(model), storyboardMaterialList: [material] }

/** @param {import('@deepseek-ai/cordis').Context} ctx - Shipped Headless with real native ownership services. */
export async function apply(ctx) {
  const ledgerRoot = join(process.env.DSH_HOME, 'jubian', 'ledger')
  await mkdir(ledgerRoot, { recursive: true })
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1,
    projects: { '2708': { limit: '1.00', unit: 'CNY' } } }))
  const ledger = new JubianLedger({ root: ledgerRoot })
  let paidPuts = 0, finished = false, noticeQueued = false, replayedUnderGuard = false
  let checkedNotice = false
  const queued = Promise.withResolvers()
  ctx.effect(() => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input.toString())
      assert.equal(url.origin, 'https://generation-watch.invalid', 'Offline watcher fixture rejects external traffic')
      const path = url.pathname.replace('/prod-api', ''), method = String(init?.method)
      const status = finished ? 'succeeded' : 'submit'
      const task = { id: 335343, scriptId: 2708, storyboardId: 916953, episodeId: 9, taskType: 1, taskStatus: status }
      let data
      if (method === 'PUT' && path === '/aigc/storyboard') {
        assert.equal(++paidPuts, 1, 'Original-key reconciliation cannot send another paid PUT')
        const payload = JSON.parse(init.body)
        assert.equal(payload.id, 916953); assert.equal(payload.isGenerate, 1)
        data = null
      } else if (method === 'GET' && path === '/aigc/storyboard/916953') data = board
      else if (method === 'GET' && path === '/aigc/asset/11') data = { id: 11, scriptId: 2708, assetType: 1,
        assetName: 'Existing CG actor', hsAssetId: 'asset-existing', hsAssetStatus: 'Active', isUsed: 1, assetUrl: image }
      else if (method === 'GET' && path === '/aigc/material/list') data = { total: 1, rows: [{ id: 111, assetId: 11,
        scriptId: 2708, hsAssetId: 'asset-existing', hsAssetStatus: 'Active', isUsed: 1, assetName: 'Existing CG actor', assetUrl: image }] }
      else if (method === 'GET' && path === '/model/charge/getSelectList') data = [{ id: 61, modelId: model.modelId,
        platformId: model.platformId, genTypes: [{ id: 71, type: 3 }], videoStandards: [{ id: 337, ratio: '16:9', resolution: '480p', genNum: 1 }] }]
      else if (method === 'GET' && path === '/admin/aigc/video/task/list') data = { total: paidPuts, rows: paidPuts ? [task] : [] }
      else if (method === 'GET' && path === '/admin/aigc/video/task/335343') data = task
      else if (method === 'POST' && path === '/admin/aigc/video/task/sub/list') data = { total: 1, rows: [{ id: 972949,
        aigcVideoTaskId: 335343, storyboardId: 916953, taskStatus: status, modelConfig: board.modelConfig,
        imageMaterials: board.storyboardMaterialList, resultList: finished ? [{ tosVideoUrl: video, firstResultId: 61 }] : [] }] }
      else throw new Error(`Unexpected offline generation-watch request ${method} ${path}`)
      return Response.json({ code: 200, data })
    }
    return () => { globalThis.fetch = originalFetch }
  })
  ctx.on('agent/created', async ({ agent }) => {
    await (await ctx.workspaceRegistry.create(process.cwd(), 'Offline native generation')).attachSession(agent.id)
  })
  ctx.on('session/event', (_session, event) => {
    if (event.type === 'agent/inbox/spliced' && event.data.inserted.some(message => message.source.kind === 'jubian-generation-watch')) {
      noticeQueued = true; queued.resolve()
    }
  })
  ctx.on('llm/stream', async function* (options, next) {
    if (!finished && options.messages.some(message => message.role === 'tool' && message.toolCallId === 'call_submit_watch')) {
      const submitted = options.messages.find(message => message.role === 'tool' && message.toolCallId === 'call_submit_watch')
      assert.equal(submitted.isError, false, JSON.stringify(submitted.content))
      finished = true
      await queued.promise
      const sessionId = options.sessionId
      assert.ok(sessionId)
      const route = { provider: selection.provider, model: selection.model }
      assert.deepEqual((await ctx.sessionController.selectModel({ sessionId, ...route, saveDefault: false })).selected, route)
      assert.deepEqual((await ctx.sessionController.selectModel({ sessionId, ...selection, saveDefault: false })).selected, selection)
      assert.equal(options.model, originalChatModel)
    }
    const notice = options.messages.find(message => message.role === 'user' && message.source.kind === 'jubian-generation-watch')
    if (notice) {
      assert.equal(options.provider, selection.provider)
      assert.equal(options.model, selection.model)
      assert.equal(options.reasoningEffort, selection.reasoningEffort)
      // The first turn reconciles while the notice is queued. Only the second turn consumes it.
      const text = typeof notice.content === 'string' ? notice.content : notice.content.find(block => block.type === 'text')?.text
      assert.match(text, /这条通知不授权提交或付费/u)
      assert.match(text, /用户已叫停、要求暂停或禁止提交时，只核对和汇报/u)
      assert.match(text, /只提交、仅核对或范围不明时，不下载、不剪辑、不渲染/u)
      assert.match(text, /未核齐委托与应有分包，只汇报本批状态。不能认定本集已交付。/u)
      assert.doesNotMatch(text, /宿主中断|jubian_media|drama_render/u)
      checkedNotice = true
    }
    const prepared = options.messages.find(message => message.role === 'tool' && message.toolCallId === 'call_prepare_watch')
    const previewPath = prepared === undefined ? undefined
      : JSON.parse(prepared.content.find(block => block.type === 'text').text).preview_path
    // Replay submits the actual preview path returned by the native tool on each platform.
    let pending
    for await (const chunk of next()) {
      if (chunk.type === 'block-start' && chunk.blockType === 'tool-call') { pending = { start: chunk }; continue }
      if (pending !== undefined && chunk.type === 'tool-call-delta') continue
      if (pending !== undefined && chunk.type === 'block-end' && chunk.block.type === 'tool-call') {
        const block = chunk.block, args = JSON.parse(block.arguments)
        if (block.id === 'call_submit_watch' || block.id === 'call_reconcile_watch') {
          assert.equal(typeof previewPath, 'string')
          args.preview_path = previewPath
        }
        const argumentsJson = JSON.stringify(args)
        yield pending.start
        yield { type: 'tool-call-delta', index: chunk.index, id: block.id, name: block.name, argumentsDelta: argumentsJson }
        yield { ...chunk, block: { ...block, arguments: argumentsJson } }
        pending = undefined
        continue
      }
      yield chunk
    }
  })
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.callId === 'call_reconcile_watch') {
      assert.equal(noticeQueued, true, 'The automatic notice must be queued before reconciliation')
      const identity = await ctx.generationWorkspaceAuthority.capture(exec.agent.session.id, exec.signal)
      assert.ok(identity)
      // The continuation holds this Agent's workspace lease; a second holder for the same Agent is refused by name.
      await assert.rejects(ctx.generationWorkspaceAuthority.acquire(identity, exec.signal,
        { owner: exec.agent, describe: () => 'snapshot probe' }), /held by the generation watch continuation/u)
      replayedUnderGuard = true
    }
    return next()
  })
  ctx.on('agent/turn-stopping', async ({ agent }) => {
    const events = agent.session.snapshotEvents()
    if (!events.some(event => event.type === 'user/message' && event.data.source.kind === 'jubian-generation-watch')) return
    assert.equal(checkedNotice, true, 'The completion notice must reach the continuation model request')
    const result = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'call_reconcile_watch')
    assert.ok(result); assert.equal(result.data.message.isError, false, JSON.stringify(result.data.message.content))
    const readback = JSON.parse(result.data.message.content.find(block => block.type === 'text').text)
    assert.equal(readback.status, 'submitted')
    assert.equal(readback.replayed, true)
    assert.equal(readback.task_id, '335343')
    assert.equal(paidPuts, 1); assert.equal(replayedUnderGuard, true)
    assert.equal((await ledger.records()).length, 1)
    assert.deepEqual(agent.model.current(), selection)
    const submission = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'call_submit_watch')
    assert.equal(submission?.data.meta?.__dsh_tool_body_meta_v1?.binding?.model?.model, originalChatModel)
    const proof = { originalChatModel, continuationChatModel: selection.model, continuationEffort: selection.reasoningEffort,
      completionNoticeQueuedDuringOriginalTurn: noticeQueued, reconciledWhileNativeGuardHeld: replayedUnderGuard,
      confirmedOriginalTask: readback.task_id, paidMockPuts: paidPuts, nativeLedgerRecords: 1, realProviderRequests: 0 }
    await writeFile(join(agent.session.header.cwd, 'watch-proof.json'), `${JSON.stringify(proof, null, 2)}\n`)
  })
  ctx.provide('snapshotWatchReady', true)
}
