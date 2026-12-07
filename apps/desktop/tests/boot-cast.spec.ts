import { readFile } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { BOOT_CAST_STAGES, renderBootCast } from '../scripts/render-boot-cast.mjs'
import { BOOT_SCENE_STEPS } from '../src/boot-scene.ts'

// boot-scene.ts imports Electron; loading the real package without its binary starts a download.
vi.mock('electron', () => ({ ipcMain: {} }))

it('ships the boot cast exactly as ds-bot draws it today (pnpm run render:boot-cast regenerates it)', async () => {
  expect(await readFile(new URL('../renderer/boot-cast.js', import.meta.url), 'utf8')).toBe(renderBootCast())
})

it('draws one production stage per startup step, without inline styles the boot document blocks', () => {
  expect(BOOT_CAST_STAGES).toHaveLength(BOOT_SCENE_STEPS.length)
  const source = renderBootCast()
  expect(source).not.toContain('style=')
  expect(source).not.toContain('%MASK%')
  expect(source).toContain('class=\\"bt-leg\\" data-leg=\\"near-left\\" transform-origin=')
})
