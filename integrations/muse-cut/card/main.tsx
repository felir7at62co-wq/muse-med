/**
 * Mounts the edit card into an element. The page that holds it gives the episodes and the host, and calls `update` when
 * the episodes change (an episode finishes, a segment is regenerated).
 *
 * @module
 */
import React from 'react'
import { createRoot } from 'react-dom/client'
import { applySkin, initSkins } from '../../../third_party/openchatcut-card/src/skins'
import '../../../third_party/openchatcut-card/src/index.css'
import './card.css'
import { Card } from './Card.tsx'
import type { CardHost } from './Card.tsx'
import type { EpisodeData } from './episode.ts'

/** What a mounted card offers its page. */
export interface MountedCard {
  update(episodes: readonly EpisodeData[]): void
  destroy(): void
}

/**
 * Mount the card.
 * @param element - Where to draw it.
 * @param options - The episodes to show and the host that answers the card.
 * @returns A handle to change the episodes and to remove the card.
 */
export function mount(element: HTMLElement, options: { episodes: readonly EpisodeData[]; host: CardHost }): MountedCard {
  initSkins()
  applySkin(matchMedia('(prefers-color-scheme: dark)').matches ? 'graphite' : 'latte')
  const root = createRoot(element)
  const draw = (episodes: readonly EpisodeData[]): void => { root.render(<Card episodes={episodes} host={options.host} />) }
  draw(options.episodes)
  return { update: draw, destroy: () => { root.unmount() } }
}
