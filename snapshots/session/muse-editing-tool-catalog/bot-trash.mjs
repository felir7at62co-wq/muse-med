/** Load the product Bot trash handler in the snapshot's execution mode. */
import { importSnapshotModule } from '../muse-fixture-import.mjs'
const trash = await importSnapshotModule(
  new URL('../../../apps/desktop-host/src/bot-trash.ts', import.meta.url),
  new URL('../../../apps/desktop-host/lib/bot-trash.js', import.meta.url),
)
export const { name, inject, Config, apply } = trash
