/** Load the real episode renderer in the same source or compiled mode as the replaying CLI. */
import { importSnapshotModule } from './muse-fixture-import.mjs'

export const { name, inject, Config, apply } = await importSnapshotModule(
  new URL('../../packages/drama/tool-episode-render/src/index.ts', import.meta.url),
  new URL('../../packages/drama/tool-episode-render/lib/index.js', import.meta.url),
)
