import { createHash } from 'node:crypto'
import { JubianError } from '@deepseek-ai/dsh-jubian'

/** Reject a held audio source or an unverifiable source when the hold list is enabled.
 * @param source - Audio URL checked by origin and pathname, allowing renewed authorization.
 */
export function assertAudioNotHeld(source: unknown): void {
  const configured = process.env.MUSE_HELD_AUDIO_URL_SHA256?.trim()
  if (!configured) return
  const url = typeof source === 'string' && URL.parse(source)
  const held = configured.toLowerCase().split(',').map(value => value.trim())
  if (!url || held.some(value => !/^[a-f0-9]{64}$/u.test(value))) {
    throw new JubianError('INVALID_ARGUMENT', '无法核验隔离音频清单或来源，暂停使用本条音频。')
  }
  const identity = createHash('sha256').update(url.origin + url.pathname).digest('hex')
  if (held.includes(identity)) {
    throw new JubianError('INVALID_ARGUMENT', '音频来源已隔离，停止登记、绑定及生成。请核验新回片的对白来源，不要改名重传。')
  }
}

/** Compare project audio while retaining origin, path, object version and media transforms.
 * @param first - Previously verified audio URL.
 * @param second - Saved audio URL with a potentially renewed CDN authorization.
 * @returns Whether the two references identify the same audio source.
 */
export function sameAudioSource(first: unknown, second: unknown): boolean {
  if (typeof first !== 'string' || typeof second !== 'string') return false
  if (first === second) return true
  const signatureFields = ['Expires', 'Signature', 'Key-Pair-Id', 'X-Amz-Algorithm', 'X-Amz-Credential',
    'X-Amz-Date', 'X-Amz-Expires', 'X-Amz-Security-Token', 'X-Amz-Signature', 'X-Amz-SignedHeaders']
  const canonical = (raw: string): string | undefined => {
    const url = URL.parse(raw)
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash) return undefined
    for (const field of signatureFields) url.searchParams.delete(field)
    return url.href
  }
  const reference = canonical(first)
  return reference !== undefined && reference === canonical(second)
}
