/** Exercise the Desktop's presentation provider inside the normal keyless Web profile. */
import { importSnapshotModule } from '../../../../snapshots/session/muse-fixture-import.mjs'

export const name = 'manuscript-reading-fixture'

/** @param {import('@deepseek-ai/cordis').Context} ctx - Isolated Web test scope. */
export async function apply(ctx) {
  const reading = await importSnapshotModule(
    new URL('../../../desktop-host/src/manuscript-reading.ts', import.meta.url),
    new URL('../../../desktop-host/lib/types/manuscript-reading.js', import.meta.url),
  )
  reading.installManuscriptReading(ctx)
}
