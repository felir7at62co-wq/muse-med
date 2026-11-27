/** Keyless storyboard and asset reads for an out-of-order selection. */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const name = 'subject-selection-order-fixture'

/** @param {import('@deepseek-ai/cordis').Context} ctx - owning snapshot context. */
export function apply(ctx) {
  const receipt = { storyboard_reads: 0, subject_list_reads: 0, parent_asset_reads: 0, unexpected_requests: 0 }
  const path = join(process.cwd(), 'provider-receipt.json')
  const save = () => writeFileSync(path, JSON.stringify(receipt, null, 2) + '\n')
  save()
  ctx.effect(() => {
    const original = globalThis.fetch
    /** @type {typeof globalThis.fetch} */
    const fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input.toString())
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
      const parent = /^\/prod-api\/aigc\/asset\/(163129|163130)$/.exec(url.pathname)
      let data
      if (url.origin === 'https://subject-selection-order.invalid' && method === 'GET') {
        if (url.pathname === '/prod-api/aigc/storyboard/1878843') {
          receipt.storyboard_reads++
          data = { id: 1878843, scriptId: 4672, isGenerate: 1, storyboardMaterialList: [],
            modelConfig: JSON.stringify({ prompt: '@[李成](lead) 与 @[林夏](guest)' }) }
        } else if (url.pathname === '/prod-api/aigc/material/list') {
          receipt.subject_list_reads++
          data = { rows: [], total: 0 }
        } else if (parent?.[1]) {
          receipt.parent_asset_reads++
          data = { id: Number(parent[1]), scriptId: 4672, delFlag: '0', hsAssetStatus: 'Active' }
        }
      }
      if (data === undefined) {
        receipt.unexpected_requests++
        save()
        throw new Error('Subject selection order fixture refuses unexpected provider traffic')
      }
      save()
      return Response.json({ code: 200, data })
    }
    globalThis.fetch = fetch
    return () => { globalThis.fetch = original }
  })
}
