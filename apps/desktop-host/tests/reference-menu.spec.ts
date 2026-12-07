/** The product "@" menu lists files and the team; DSH's Session list is not offered there. */
import { join } from 'node:path'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { expect, it } from 'vitest'

it('turns off Session candidates, so the "@" menu never lists Bot parts, group relays or skill reviews by id', () => {
  const product = loadOverlayPatches('muse-med', join(import.meta.dirname, '../config/desktop.cordis.patch.yml'))
  expect(product.filter(patch => patch.id === 'session-reference').map((patch): unknown => patch.config)).toEqual([{ sessionCandidates: false }])
})
