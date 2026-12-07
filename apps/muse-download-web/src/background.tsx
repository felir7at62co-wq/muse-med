/**
 * The hero's full-screen backdrop.
 *
 * The animated stack comes from `shaders` (WebGPU only) and loads as its own chunk after the first paint. A still
 * gradient sits under it at all times, so a browser without WebGPU, a visitor who asked for less motion, a GPU the
 * package reports unusable, or a failed chunk load all leave a finished background instead of an empty rectangle.
 * The package has no pause control, so the stack unmounts while the tab is hidden and mounts again when it returns.
 */
import { Component, Suspense, lazy, useEffect, useState } from 'react'
import type { ReactNode } from 'react'

const ShaderStack = lazy(() => import('./shader-stack'))

/** Whether the visitor asked for less motion. */
function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Whether this browser exposes WebGPU at all; the package reports a GPU that still cannot run it. */
function hasWebGPU(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator
}

/**
 * Whether the hero will try the animation, decided once at first render so the hero's height never jumps.
 * A GPU the package later reports unusable still leaves the gradient under a full-height hero.
 * @returns False when the visitor asked for less motion or the browser has no WebGPU.
 */
export function canAnimate(): boolean {
  return !prefersReducedMotion() && hasWebGPU()
}

/** Keeps a failed chunk load or render from taking the page down; the gradient stays. */
class Contained extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children
  }
}

/** The still backdrop shown whenever the animation is absent. */
export function StaticBackdrop(): React.JSX.Element {
  return (
    <div
      aria-hidden="true"
      data-testid="static-backdrop"
      className="absolute inset-0"
      style={{ background: 'radial-gradient(120% 90% at 15% 10%, #ffffff 0%, #f4f4f4 45%, #efefef 100%), radial-gradient(60% 50% at 85% 85%, rgba(255,95,3,0.08) 0%, rgba(255,95,3,0) 70%)' }}
    />
  )
}

/** The hero backdrop: still gradient first, animation once the browser can run it. */
export function ShaderBackdrop(): React.JSX.Element {
  const [able, setAble] = useState(false)
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden)
  const [unavailable, setUnavailable] = useState(false)

  useEffect(() => {
    if (!canAnimate()) return undefined
    // One frame after mount, so the headline and buttons paint before the WebGPU context is created.
    const frame = requestAnimationFrame(() => { setAble(true) })
    return () => { cancelAnimationFrame(frame) }
  }, [])

  useEffect(() => {
    const update = (): void => { setVisible(!document.hidden) }
    document.addEventListener('visibilitychange', update)
    return () => { document.removeEventListener('visibilitychange', update) }
  }, [])

  const animate = able && visible && !unavailable
  return (
    <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden" aria-hidden="true">
      <StaticBackdrop />
      {animate && (
        // Positioned like the gradient and later in the document, so the canvas paints above it.
        <div className="absolute inset-0" data-testid="shader-layer">
          <Contained>
            <Suspense fallback={null}>
              <ShaderStack onUnavailable={() => { setUnavailable(true) }} />
            </Suspense>
          </Contained>
        </div>
      )}
    </div>
  )
}
