// Endpoints that can hand out or change secrets/capabilities need a device
// unlock. Cancel means the call was never sent.
// Muse: an endpoint in UNLOCK_REUSE_MS skips the prompt within its window after the last
// successful unlock in this app process; the others ask every time.
import * as LocalAuth from 'expo-local-authentication'
import { t } from '../ui/i18n.ts'
import { GATED, UNLOCK_REUSE_MS } from './gated.ts'
export { GATED } from './gated.ts'

let lastUnlockAt: number | null = null

export async function ensureUnlock(endpoint: string): Promise<void> {
  if (!GATED.has(endpoint)) return
  const reuse = UNLOCK_REUSE_MS.get(endpoint)
  if (reuse !== undefined && lastUnlockAt !== null) {
    const elapsed = Date.now() - lastUnlockAt
    if (elapsed >= 0 && elapsed < reuse) return
  }
  const level = await LocalAuth.getEnrolledLevelAsync()
  if (level === LocalAuth.SecurityLevel.NONE) {
    throw Object.assign(new Error(t('Set a screen lock on this phone to do this')), { code: 'unlock/unavailable' })
  }
  const result = await LocalAuth.authenticateAsync({ promptMessage: t('Unlock to continue'), cancelLabel: t('Cancel'), disableDeviceFallback: false })
  if (!result.success) throw Object.assign(new Error(t('Canceled')), { code: 'unlock/canceled' })
  lastUnlockAt = Date.now()
}
