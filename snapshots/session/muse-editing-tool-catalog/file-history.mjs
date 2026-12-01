/** Load the product file history in the snapshot's execution mode. */
import { importSnapshotModule } from '../muse-fixture-import.mjs'
const history = await importSnapshotModule(
  new URL('../../../apps/desktop-host/src/file-history.ts', import.meta.url),
  new URL('../../../apps/desktop-host/lib/file-history.js', import.meta.url),
)
export const { name, inject, Config, apply } = history
