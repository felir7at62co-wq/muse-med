/** Offline proof that an out-of-range submission never reaches provider transport. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const name = 'production-scope-fixture'

export function apply(ctx) {
  const preview = JSON.parse(readFileSync(join(process.cwd(), 'project/video_tasks/episode-16.prepared.json'), 'utf8'))
  const payload = preview.payload, model = JSON.parse(payload.modelConfig), material = payload.storyboardMaterialList[0]
  const ledger = join(process.env.DSH_HOME, 'jubian/ledger')
  mkdirSync(ledger, { recursive: true })
  writeFileSync(join(ledger, 'authorization.json'), JSON.stringify({ version: 1, projects: {
    '2708': { limit: '1', unit: 'CNY' },
  } }))
  ctx.effect(() => {
    const originalFetch = globalThis.fetch
    const OriginalDate = Date
    const proof = { requests: 0, paid_puts: 0 }
    const save = () => writeFileSync(join(process.cwd(), 'submission-proof.json'), JSON.stringify(proof, null, 2) + '\n')
    save()
    class FixtureDate extends OriginalDate {
      constructor(...args) { super(...(args.length === 0 ? [1790682041000] : args)) }
      static now() { return 1790682041000 }
    }
    globalThis.Date = FixtureDate
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input.toString())
      if (url.hostname !== 'production-scope.invalid') throw new Error('This fixture refuses external traffic')
      proof.requests++
      const path = url.pathname.replace('/prod-api', ''), method = init?.method
      let data
      if (path === '/aigc/storyboard/916953' && method === 'GET') data = payload
      else if (path === '/model/charge/getSelectList') data = [{ ...model, id: 61,
        genTypes: [{ id: 71, type: 3 }], videoStandards: [{ id: 337, ratio: '16:9', resolution: '480p', genNum: 1 }] }]
      else if (path === '/aigc/asset/11') data = { id: 11, scriptId: 2708, assetType: 1,
        assetName: material.fileName, assetUrl: material.materialUrl }
      else if (path === '/aigc/material/list') data = { total: 1, rows: [{ id: 111, assetId: 11, scriptId: 2708,
        hsAssetId: material.assetId, hsAssetStatus: 'Active', isUsed: 1, materialType: 1,
        assetName: material.fileName, assetUrl: material.materialUrl }] }
      else if (path === '/aigc/storyboard' && method === 'PUT') { proof.paid_puts++; data = null }
      else if (path === '/admin/aigc/video/task/list') data = { total: proof.paid_puts, rows: proof.paid_puts
        ? [{ id: 500016, scriptId: 2708, storyboardId: 916953, episodeId: 416, episodeCount: 16, taskType: 1 }] : [] }
      else if (path === '/admin/aigc/video/task/500016') data = {
        id: 500016, scriptId: 2708, storyboardId: 916953, episodeId: 416, episodeCount: 16, taskType: 1 }
      else if (path === '/admin/aigc/video/task/sub/list') data = { total: 1, rows: [{ id: 500017,
        aigcVideoTaskId: 500016, storyboardId: 916953, taskStatus: 'submit',
        imageMaterials: payload.storyboardMaterialList, modelConfig: payload.modelConfig }] }
      else throw new Error(`Unexpected offline request ${method} ${path}`)
      save()
      return Response.json({ code: 200, data })
    }
    return () => { globalThis.fetch = originalFetch; globalThis.Date = OriginalDate }
  })
}
