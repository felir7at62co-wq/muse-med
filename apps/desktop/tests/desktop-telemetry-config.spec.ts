/** The Desktop overlay keeps every upstream harness telemetry export unmounted. */
import { fileURLToPath } from 'node:url'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { expect, it } from 'vitest'

const patches = (path: string) => loadOverlayPatches('muse-med', fileURLToPath(new URL(path, import.meta.url)))
const base = patches('../../../packages/bundle/base/cordis.patch.yml')
const webApp = patches('../../../packages/bundle/web-app/cordis.patch.yml')
const desktop = patches('../../desktop-host/config/desktop.cordis.patch.yml')
const exporters = ['product-analytics', 'desktop-product-telemetry', 'session-telemetry-otel']

it('disables the upstream product analytics and the feedback Session-log upload', () => {
  const upstream = composeEntries([base, webApp])
  const rows = composeEntries([base, webApp, desktop])
  for (const id of exporters) {
    const shipped = upstream.find(row => row.id === id)
    expect(shipped, id).toBeDefined()
    expect(shipped?.disabled, id).not.toBe(true)
    expect(rows.find(row => row.id === id), id).toMatchObject({ disabled: true })
  }
})

it('mounts no row configured with the upstream harness collector', () => {
  const rows = composeEntries([base, webApp, desktop])
  const mounted = rows.filter(row => row.disabled !== true && JSON.stringify(row.config ?? {}).includes('deepseeksvc.com'))
  expect(mounted.map(row => row.id)).toEqual([])
})
