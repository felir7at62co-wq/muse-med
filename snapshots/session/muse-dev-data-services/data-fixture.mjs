/** Check the actual development directory in a session with no connected services. */
import assert from 'node:assert/strict'
import { importSnapshotModule } from '../muse-fixture-import.mjs'

const { installDevelopmentDataDirectory } = await importSnapshotModule(
  new URL('../../../apps/desktop-host/src/development-data.ts', import.meta.url),
  new URL('../../../apps/desktop-host/lib/types/development-data.js', import.meta.url),
)

/** Loader name for this development-only headless session. */
export const name = 'snapshot-dev-data-services'
/** The development directory registers against the production tool registry. */
export const inject = ['tools']

/**
 * Exercise the actual directory with no account, network calls or remote tools.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Headless profile context.
 */
export function apply(ctx) {
  installDevelopmentDataDirectory(ctx)
  ctx.on('tools/execute', async (exec, next) => {
    assert.equal(exec.name, 'muse_data_services')
    const result = await next()
    assert.equal(result.isError, false, JSON.stringify(result.content))
    assert.deepEqual(result.value.connections, [])
    assert.deepEqual(result.value.missing, ['fanqie', 'hongguo', 'adx', 'download'])
    assert.ok(result.value.guidance.some(line => line.includes('未列出番茄 IP 书单')))
    return result
  })
}
