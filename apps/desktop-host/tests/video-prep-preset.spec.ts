/** Both short-drama presets configure prepared video OCR, and their directory expression follows the product home. */
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { evaluate } from '@deepseek-ai/cordis-plugin-loader/src/config/utils.ts'
import { describe, expect, it } from 'vitest'
import Augment from 'yaml'

const PRESETS = ['short-drama', 'short-drama-v2'] as const

interface Row { id: string; config?: Record<string, { __jsExpr: string }> }

/** The `!!js` expression each preset passes as `prepDirectory`, read from the real preset file. */
async function expression(preset: (typeof PRESETS)[number]): Promise<string> {
  const raw = await readFile(new URL(`../presets/${preset}/agent.cordis.yml`, import.meta.url), 'utf8')
  const rows = (await Augment.parse(raw, { customTags: [{
    tag: 'tag:yaml.org,2002:js', resolve: (value: string) => ({ __jsExpr: value }),
  }] })) as Row[]
  const row = rows.find(candidate => candidate.id === 'tool-video-inspect')
  const value = row?.config?.prepDirectory
  if (value?.__jsExpr === undefined) throw new Error(`${preset} configures no prepDirectory expression`)
  return value.__jsExpr
}

/** Run one preset expression with exactly this process environment. */
function resolveWith(source: string, env: NodeJS.ProcessEnv): unknown {
  const saved = process.env
  const next = Object.fromEntries(Object.entries(saved)
    .filter(([key]) => key !== 'MUSE_VIDEO_PREP_DIR' && key !== 'DSH_HOME'))
  try {
    process.env = { ...next, ...env }
    return evaluate({}, source)
  } finally {
    process.env = saved
  }
}

describe.each(PRESETS)('%s prepared video OCR', (preset) => {
  it('uses MUSE_VIDEO_PREP_DIR when it names a directory, and turns preparation off when it is empty', async () => {
    const source = await expression(preset)
    expect(resolveWith(source, { MUSE_VIDEO_PREP_DIR: '/opt/muse/cloud/state/video-prep', DSH_HOME: '/home/muse/.muse' }))
      .toBe('/opt/muse/cloud/state/video-prep')
    expect(resolveWith(source, { MUSE_VIDEO_PREP_DIR: '', DSH_HOME: '/home/muse/.muse' })).toBeUndefined()
  })

  it('falls back to the product home, and disables preparation without either setting', async () => {
    const source = await expression(preset)
    expect(resolveWith(source, { DSH_HOME: '/home/muse/.muse' })).toBe(join('/home/muse/.muse', 'perception', 'video-prep'))
    expect(resolveWith(source, {})).toBeUndefined()
  })

  it('leaves the capacity at its documented default instead of overriding it in the preset', async () => {
    const raw = await readFile(new URL(`../presets/${preset}/agent.cordis.yml`, import.meta.url), 'utf8')
    expect(raw).not.toMatch(/prepMaxBytes|prepMinFreeBytes/u)
  })
})

it('the expression yields an absolute directory for an absolute product home', async () => {
  const source = await expression('short-drama')
  const resolved = resolveWith(source, { DSH_HOME: '/home/muse/.muse' })
  expect(typeof resolved).toBe('string')
  expect(isAbsolute(resolved as string)).toBe(true)
})
