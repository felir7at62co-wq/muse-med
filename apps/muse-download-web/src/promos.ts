/**
 * The promotional videos the page shows. Videos live in the public object store, never in the page's static files; the
 * poster beside each ships with the page so the card shows before anything is played. Upload a new video with
 * `apps/desktop/scripts/publish-muse-promo-videos.mjs`, which writes the same `site/promo/muse-<version>.mp4` key.
 */

/** Public object store root the videos are played from. */
export const PROMO_ORIGIN = 'https://muse.tos-cn-beijing.volces.com'

/** One promotional video: the version it presents, its title and its length. */
export interface Promo {
  readonly version: string
  readonly title: string
  readonly seconds: number
}

/** Newest first. */
export const PROMOS: readonly Promo[] = [
  { version: '1.2.9', title: '这次更新了什么', seconds: 15 },
  { version: '1.2.2', title: '有了故事，接下来呢？', seconds: 52 },
]

/**
 * Where one promo's video is played from.
 * @param promo - The promo.
 * @returns The public address of its MP4.
 */
export const promoVideo = (promo: Promo): string => `${PROMO_ORIGIN}/site/promo/muse-${promo.version}.mp4`

/**
 * One promo's length as the card shows it.
 * @param seconds - Whole seconds.
 * @returns `m:ss`.
 */
export const promoLength = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
