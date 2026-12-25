/** Private account listeners for the optional Skill client and retired-site checks. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { createAccountServer } from '../../../../../services/muse-accounts/gateway.mjs'
import { openStore } from '../../../../../services/muse-accounts/store.mjs'
import { archivedMarketServer } from '../../../../../services/muse-accounts/test-fixtures/archived-market.mjs'

/**
 * Start the current account gateway, or the isolated v1 API for a supplied catalog proxy.
 * @param {string} root Private directory owned by the caller.
 * @param {object} [market] Loopback catalog proxy, omitted when checking the current gateway.
 * @returns {Promise<object>} Temporary accounts, listener origin, request and tenant counters, and awaited cleanup.
 */
export async function startAccounts(root, market) {
  const store = await openStore(join(root, 'accounts.json'))
  const password = 'browser-market-local-password'
  const roles = {
    creator: await store.create('market_creator', password),
    admin: await store.create('market_admin', password, { admin: true }),
    reader: await store.create('market_reader', password),
  }
  const carrier = createServer()
  let tenantStarts = 0
  const legacy = { catalog: 0, downloads: 0 }
  const observeLegacy = request => {
    const path = request.url?.split('?')[0]
    if (path === '/market/catalog.json') legacy.catalog++
    if (path?.startsWith('/market/downloads/')) legacy.downloads++
  }
  async function close() {
    carrier.stopAdmission?.()
    if (carrier.listening) {
      const closed = once(carrier, 'close')
      carrier.close()
      carrier.closeAllConnections()
      await closed
    }
    carrier.off('request', observeLegacy)
    await Promise.all([carrier.closeFeishuLogin?.(), carrier.closeWebSearch?.(), carrier.closeNativeJubian?.()])
  }
  try {
    carrier.listen(0, '127.0.0.1')
    await once(carrier, 'listening')
    const address = carrier.address()
    assert.ok(address && typeof address !== 'string')
    // Chromium accepts the Secure account cookie on its trusted localhost origin.
    const origin = `http://localhost:${address.port}`
    const options = { httpServer: carrier, publicOrigin: origin, store, workspaceMode: 'desktop',
      cookieName: '__Host-muse', devOnlyAdmin: false, environment: 'development', maintenanceFile: join(root, 'maintenance.json'),
      runtime: { ensure: async () => { tenantStarts++; throw new Error('Skill-market browsing must not start a tenant') } } }
    if (market === undefined) createAccountServer(options)
    else archivedMarketServer({ ...options, market })
    carrier.on('request', observeLegacy)
    return { origin, roles, password, tenantStarts: () => tenantStarts, legacyRequests: () => ({ ...legacy }), close }
  } catch (error) {
    await close()
    throw error
  }
}
