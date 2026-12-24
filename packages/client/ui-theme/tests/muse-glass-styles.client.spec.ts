/** Neutral glass belongs to the Muse composer and left navigation, with a solid accessible fallback. */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { parseRules } from './stylesheet-scan.ts'

function sheet(path: string): string {
  return readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
}

const theme = sheet('ui-theme/src/styles/design-platform.css')
const light = new Map(parseRules(theme).find(rule => rule.selectors.includes('html[data-muse] body'))?.declarations)

it.each(['glass', 'rail'])('keeps the light %s translucent with a subtle reflection on white', (surface) => {
  const fill = light.get('--dsw-alias-muse-' + surface) ?? ''
  const layers = [...fill.matchAll(/linear-gradient\(([^)]+)\)/g)]
  expect(layers).toHaveLength(2)
  // The sum of the darkest premultiplied stops bounds the shadow at any angle or aspect ratio.
  let loss = 0
  for (const [layer] of layers) {
    const stops = layer.match(/#[\da-f]+/gi) ?? []
    expect(stops.length).toBeGreaterThan(1)
    const shade = stops.map((stop) => {
      expect(stop).toMatch(/^#([\da-f]{2})\1\1[\da-f]{2}$/i)
      const alpha = Number.parseInt(stop.slice(7), 16) / 255
      expect(alpha).toBeLessThan(1)
      return (255 - Number.parseInt(stop.slice(1, 3), 16)) * alpha
    })
    expect(Math.min(...shade)).toBe(0)
    loss += Math.max(...shade)
  }
  expect(loss).toBeGreaterThan(5)
  expect(loss).toBeLessThan(15)
})

it('reserves the glass edge and inset highlight for the composer, left sidebar and its opener', () => {
  const consumers = [
    ['ui-conversation/src/client/skeleton/InputBar.module.css', 'glass'],
    ['ui-layout/src/client/AppFrame.module.css', 'rail'],
    ['ui-sidebar/src/client/HeaderLeadingControls.module.css', 'rail'],
  ] as const
  for (const [path, token] of consumers) {
    const css = sheet(path)
    expect(css).toContain('background: var(--dsw-alias-muse-' + token + ')')
    expect(css).toContain('border: 1px solid var(--dsw-alias-muse-edge)')
    expect(css).toContain('box-shadow: var(--dsw-alias-muse-inset)')
  }
  const right = sheet('ui-sidebar-right/src/client/shell/SidebarRight.module.css')
  expect(right).toContain('background: var(--dsw-alias-bg-base)')
  expect(right).toContain('border-inline-start: 1px solid var(--dsw-alias-muse-seam)')
  expect(right).not.toMatch(/--dsw-alias-muse-(glass|rail|inset|frost)/)
})

it('uses solid surfaces without frost or inset shadows when transparency is reduced', () => {
  const fallback = theme.slice(theme.indexOf('@media (prefers-reduced-transparency: reduce), (forced-colors: active)'))
  const values = new Map(parseRules(fallback).find(rule => rule.selectors.includes('html[data-muse] body'))?.declarations)
  expect(values.get('--dsw-alias-muse-frost')).toBe('none')
  expect(values.get('--dsw-alias-muse-inset')).toBe('none')
  expect(values.get('--dsw-alias-muse-rail')).toBe('var(--dsw-alias-bg-base)')
  expect(values.get('--dsw-alias-muse-glass')).toBe('var(--dsw-alias-bg-base)')
})
