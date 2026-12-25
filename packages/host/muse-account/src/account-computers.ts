/** Validate the gateway's personal desktop list and expose only its five display fields. */
import { z } from 'zod'
import { readMuseAccountJson } from './account-details.ts'
import { MuseGatewayError } from './gateway-error.ts'
import { maskSecrets } from './secret-redaction.ts'
import { parseMuseSessionCookie } from './session-cookie.ts'
import type { MuseAccountComputers } from './types.ts'

// Match the gateway store, including old single-device bindings with no recorded date.
const device = z.object({
  id: z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u),
  name: z.string().max(80).refine(name => name.trim().length > 0 && !/\p{Cc}/u.test(name)),
  platform: z.enum(['win32', 'darwin', 'linux', 'unknown']),
  lastSeenAt: z.number().int().nonnegative().refine(ms => Number.isFinite(new Date(ms).getTime())).nullable(),
  state: z.enum(['online', 'offline']),
})
const listing = z.object({ devices: z.array(device).max(1000) })

/**
 * Strip unrecognized fields and mask any login secret echoed in a user-controlled device name.
 * @param response - Successful response from the account's device endpoint.
 * @param cookie - Private session cookie sent with this request, used only to suppress echoes.
 * @returns A validated list in gateway order, preserving a genuine empty result.
 */
export async function readMuseAccountComputers(response: Response, cookie: string): Promise<MuseAccountComputers> {
  const parsed = listing.safeParse(await readMuseAccountJson(response))
  if (!parsed.success) throw new MuseGatewayError('gateway-rejected')
  const { devices } = parsed.data
  if (new Set(devices.map(entry => entry.id)).size !== devices.length) throw new MuseGatewayError('gateway-rejected')
  const token = parseMuseSessionCookie(cookie)?.value
  const secrets = token && token.length >= 16 ? [cookie, token] : [cookie]
  return { devices: devices.map(entry => ({ ...entry, name: maskSecrets(entry.name, secrets) })) }
}
