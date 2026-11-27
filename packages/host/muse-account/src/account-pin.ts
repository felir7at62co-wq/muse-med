/** Account pin: a host that serves one person accepts only the gateway account named in a root-written file. */
import { readFile } from 'node:fs/promises'
import type { MuseAccountIdentity } from './gateway.ts'

const ACCOUNT_ID = /^[0-9a-f]{16}$/u

/**
 * Decide whether an identity is the account pinned for this host.
 * @param pinFile - Absolute pin file path; omitted means no pin and every account is allowed.
 * @param identity - Identity confirmed by the gateway.
 * @returns True without a pin, or when the freshly read pin equals the identity's account id. An absent or malformed
 * file, or an identity without an account id, is not allowed. The file is read on every call, so a pin written or
 * removed after the host started applies at the next sign-in or connection.
 */
export async function museAccountAllowed(pinFile: string | undefined, identity: MuseAccountIdentity): Promise<boolean> {
  if (pinFile === undefined) return true
  let content: string
  try { content = await readFile(pinFile, 'utf8') }
  catch (_error) { return false /* No readable pin: refuse every account rather than serve an unpinned host. */ }
  const pinned = content.replace(/\n$/u, '')
  return ACCOUNT_ID.test(pinned) && identity.accountId === pinned
}
