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
