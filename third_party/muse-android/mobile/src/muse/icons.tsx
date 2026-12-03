// Muse: the home page's own icons, drawn as in the phone mockups (.artifacts/mobile-app/样稿): the Inbox
// tray beside search, and the bottom entries for the Bots and progress.
import { createElement as h } from 'react'
import Svg, { Circle, Path } from 'react-native-svg'
import { useTheme } from '../ui/tokens.ts'

interface IconProps { size?: number; color?: string }

const stroke = (color: string) => ({ fill: 'none', stroke: color, strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const })

/** The Inbox: a tray, as the desktop's Inbox entry. */
export function InboxIcon({ size = 19, color }: IconProps) {
  const { p } = useTheme()
  return h(Svg, { width: size, height: size, viewBox: '0 0 24 24', ...stroke(color ?? p.ink) },
    h(Path, { d: 'M3.5 13.5 6 5.5h12l2.5 8v5a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-5Z' }),
    h(Path, { d: 'M3.5 13.5h5l1.2 2.2h4.6l1.2-2.2h5' }))
}

/** The Bots entry: a speech bubble. */
export function ChatsIcon({ size = 24, color }: IconProps) {
  const { p } = useTheme()
  return h(Svg, { width: size, height: size, viewBox: '0 0 24 24', ...stroke(color ?? p.ink) },
    h(Path, { d: 'M5 5.5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7.5L7 20.5v-3H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z' }),
    h(Path, { d: 'M8.5 11.5h.01M12 11.5h.01M15.5 11.5h.01', strokeWidth: 2.4 }))
}

/** The progress entry: sliders. */
export function ProgressIcon({ size = 24, color }: IconProps) {
  const { p } = useTheme()
  return h(Svg, { width: size, height: size, viewBox: '0 0 24 24', ...stroke(color ?? p.ink) },
    h(Path, { d: 'M4 6h10M4 12h16M4 18h7' }),
    h(Circle, { cx: 18, cy: 6, r: 1.6 }),
    h(Circle, { cx: 14, cy: 18, r: 1.6 }))
}
