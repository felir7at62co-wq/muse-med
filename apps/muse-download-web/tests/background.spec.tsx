// @vitest-environment jsdom
/** The animated backdrop runs only where it can and should, and always sits above the still gradient. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'

let reportUnavailable: (() => void) | undefined
vi.mock('../src/shader-stack', () => ({
  default: ({ onUnavailable }: { onUnavailable: () => void }) => {
    reportUnavailable = onUnavailable
    return <canvas data-testid="shader-canvas" />
  },
}))

const { ShaderBackdrop } = await import('../src/background')

function allowMotion(reduce: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduce && query.includes('reduce'), media: query }))
}
function offerWebGPU(present: boolean): void {
  if (present) Object.defineProperty(window.navigator, 'gpu', { value: {}, configurable: true })
  else Reflect.deleteProperty(window.navigator, 'gpu')
}
function setHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  reportUnavailable = undefined
  setHidden(false)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  offerWebGPU(false)
})

describe('hero backdrop', () => {
  it('mounts the shader as a positioned layer after the gradient, so it paints above it', async () => {
    allowMotion(false)
    offerWebGPU(true)
    render(<ShaderBackdrop />)
    const layer = await screen.findByTestId('shader-layer')
    expect(layer.className).toContain('absolute')
    const gradient = screen.getByTestId('static-backdrop')
    expect(gradient.compareDocumentPosition(layer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(await screen.findByTestId('shader-canvas')).toBeTruthy()
  })

  it('keeps only the gradient without WebGPU or when the visitor asked for less motion', async () => {
    allowMotion(false)
    offerWebGPU(false)
    const { unmount } = render(<ShaderBackdrop />)
    await new Promise((resolve) => { setTimeout(resolve, 50) })
    expect(screen.queryByTestId('shader-layer')).toBeNull()
    expect(screen.getByTestId('static-backdrop')).toBeTruthy()
    unmount()

    allowMotion(true)
    offerWebGPU(true)
    render(<ShaderBackdrop />)
    await new Promise((resolve) => { setTimeout(resolve, 50) })
    expect(screen.queryByTestId('shader-layer')).toBeNull()
  })

  it('stops while the tab is hidden, returns when it is shown, and gives up for good when the GPU cannot run it', async () => {
    allowMotion(false)
    offerWebGPU(true)
    render(<ShaderBackdrop />)
    await screen.findByTestId('shader-layer')
    act(() => { setHidden(true) })
    expect(screen.queryByTestId('shader-layer')).toBeNull()
    act(() => { setHidden(false) })
    await screen.findByTestId('shader-canvas')
    act(() => { reportUnavailable?.() })
    await waitFor(() => { expect(screen.queryByTestId('shader-layer')).toBeNull() })
    expect(screen.getByTestId('static-backdrop')).toBeTruthy()
  })
})
