/** Muse artwork for the navigation and the empty conversation. */
import { useEffect, useRef } from 'react'
import { particles } from './particles.ts'
import type { HeroBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { HostObservable, InjectFace } from '@deepseek-ai/dsh-client-ui-slots'

/** Artwork URL derived from the resolved application color scheme. */
export interface BrandInjected {
  readonly hooks: { readonly logo: HostObservable<string> }
}

/**
 * Render the supplied muse-med artwork for the active application theme.
 * @param props - Host-supplied mark size, placement, and reactive artwork URL.
 * @returns a decorative image; the host provides the accessible action label.
 */
export function OfficialBrandMark({ size, className, useLogo }: HeroBrandMarkOwnerProps & InjectFace<BrandInjected>) {
  return <img src={useLogo(value => value)} width={size} height={size} className={className} alt="" aria-hidden="true" />
}

/**
 * Paint the greeting as dots without a base silhouette. Offscreen sessions
 * can stay mounted, so suspend the clock when the mark leaves the viewport.
 * @param props - Host geometry and theme subscription.
 * @returns A decorative high-resolution particle canvas.
 */
export function ParticleMark({ className, useLogo }: HeroBrandMarkOwnerProps & InjectFace<BrandInjected>) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const artwork = useLogo(value => value)
  useEffect(() => {
    const node = canvas.current
    const context = node?.getContext('2d')
    if (!node || !context) return
    const scale = 192 / 42
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let handle = 0
    let visible = true
    let last = -Infinity
    const paint = (now: number) => {
      const turn = now * Math.PI / 2400 + 2.1
      context.clearRect(0, 0, 192, 192)
      context.fillStyle = getComputedStyle(node).color
      context.beginPath()
      for (const [x, y, coverage, noise] of particles) {
        const phase = turn - (x - y) * 0.028 + Math.cos(0.056 * y) * 0.38
        const drift = Math.sin(0.048 * x + 0.023 * y + turn)
        const light = 0.47 + 0.26 * Math.cos(phase) + 0.16 * drift + 0.13 * (x - y) / 192
        const amount = Math.min(1, Math.max(0, 0.54 + (noise - light) * 1.5))
        const width = (0.52 + 0.41 * amount) * scale * coverage
        context.roundRect(x + drift * scale * 0.037 - width / 2,
          y + Math.sin(phase) * scale * 0.04 - width / 2, width, width, width * 0.23)
      }
      context.fill()
    }
    const frame = (now: number) => {
      if (now - last >= 32) { paint(now); last = now }
      handle = requestAnimationFrame(frame)
    }
    const update = () => {
      cancelAnimationFrame(handle)
      if (motion.matches) paint(0)
      else if (visible && !document.hidden) handle = requestAnimationFrame(frame)
    }
    const observer = new IntersectionObserver(([entry]) => { visible = !!entry?.isIntersecting; update() })
    observer.observe(node)
    document.addEventListener('visibilitychange', update)
    motion.addEventListener('change', update)
    update()
    return () => {
      cancelAnimationFrame(handle)
      observer.disconnect()
      document.removeEventListener('visibilitychange', update)
      motion.removeEventListener('change', update)
    }
  }, [artwork])
  return <canvas className={className} ref={canvas} width={192} height={192} aria-hidden="true" />
}
