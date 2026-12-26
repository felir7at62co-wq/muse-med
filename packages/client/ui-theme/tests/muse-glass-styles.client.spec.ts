/** Only the composer reflects light. The native sidebar uses a uniform tint below the work surface. */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { parseRules } from './stylesheet-scan.ts'

function sheet(path: string): string {
  return readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
}

const theme = sheet('ui-theme/src/styles/design-platform.css')
const light = new Map(parseRules(theme).find(rule => rule.selectors.includes('html[data-muse] body'))?.declarations)

it('keeps the light composer translucent with a subtle reflection on white', () => {
  const fill = light.get('--dsw-alias-muse-glass') ?? ''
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

it('keeps both navigation themes flat and leaves native blur to the macOS compositor', () => {
  const rules = parseRules(theme)
  const tint = (selector: string) => new Map(rules.find(rule => rule.selectors.includes(selector))?.declarations)
    .get('--dsw-alias-muse-rail')
  expect(tint('html[data-muse] body')).toBe('color-mix(in srgb, #fff 27%, #eaeaea)')
  expect(tint('html[data-muse] body[data-ds-dark-theme]')).toBe('#242424')
  const desktop = "html[data-muse]:where([data-platform='darwin']) body"
  expect(tint(desktop)).toBe('rgb(255 255 255 / 19%)')
  expect(tint(desktop + '[data-ds-dark-theme]')).toBe('rgb(18 18 18 / 32%)')
  const frame = sheet('ui-layout/src/client/AppFrame.module.css')
  const opener = sheet('ui-sidebar/src/client/HeaderLeadingControls.module.css')
  expect(frame).toContain('background: var(--dsw-alias-muse-rail)')
  expect(frame).toContain('box-shadow: var(--dsw-alias-muse-sheet-shadow)')
  expect(opener).toContain('background: var(--dsw-alias-muse-opener)')
  expect(frame + opener).not.toMatch(/--dsw-alias-muse-(glass|inset|frost|edge)/)
})

it('reserves the glass edge and inset highlight for the composer and keeps the right pane solid', () => {
  const composer = sheet('ui-conversation/src/client/skeleton/InputBar.module.css')
  expect(composer).toContain('background: var(--dsw-alias-muse-glass)')
  expect(composer).toContain('border: 1px solid var(--dsw-alias-muse-edge)')
  expect(composer).toContain('box-shadow: var(--dsw-alias-muse-inset)')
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
  expect(values.get('--dsw-alias-muse-rail')).toBe('var(--dsw-static-neutral-bluish-75)')
  expect(values.get('--dsw-alias-muse-rail-edge')).toBe('none')
  expect(values.get('--dsw-alias-muse-sheet-shadow')).toBe('none')
  expect(values.get('--dsw-alias-muse-opener-frost')).toBe('none')
  expect(values.get('--dsw-alias-muse-opener-shadow')).toBe('none')
  expect(values.get('--dsw-alias-muse-glass')).toBe('var(--dsw-alias-bg-base)')
})
