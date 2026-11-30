/**
 * Mounts the edit card into an element. The page that holds it gives the episodes and the host, and calls `update` when
 * the episodes change (an episode finishes, a segment is regenerated).
 *
 * @module
 */
import { createRoot } from 'react-dom/client'
import { applySkin, initSkins } from '../../../third_party/openchatcut-card/src/skins'
import '../../../third_party/openchatcut-card/src/index.css'
import './card.css'
import { Card } from './Card.tsx'
import type { CardHost, CardSetting } from './Card.tsx'
import type { EpisodeData } from './episode.ts'

/** What a mounted card offers its page. */
export interface MountedCard {
  /** Show other episodes; the setting stays as it was when none is given. */
  update(episodes: readonly EpisodeData[], setting?: CardSetting): void
  destroy(): void
}

/**
 * Mount the card.
 * @param element - Where to draw it.
 * @param options - The episodes to show, the host that answers the card, and the language and what the machine can do.
 * @returns A handle to change the episodes and the setting, and to remove the card.
 */
export function mount(element: HTMLElement, options: { episodes: readonly EpisodeData[]; host: CardHost; setting?: CardSetting }): MountedCard {
  // OpenChatCut's timeline and menus take their colours from its skin, which follows the page's light or dark scheme.
  initSkins()
  const dark = matchMedia('(prefers-color-scheme: dark)')
  const skin = (): void => { applySkin(dark.matches ? 'graphite' : 'latte') }
  skin()
  dark.addEventListener('change', skin)
  const root = createRoot(element)
  let setting: CardSetting = options.setting ?? {}
  let shown = options.episodes
  const draw = (episodes: readonly EpisodeData[], next?: CardSetting): void => {
    shown = episodes
    if (next !== undefined) setting = next
    root.render(<Card episodes={shown} host={options.host} setting={setting} />)
  }
  draw(options.episodes)
  return { update: draw, destroy: () => { dark.removeEventListener('change', skin); root.unmount() } }
}
