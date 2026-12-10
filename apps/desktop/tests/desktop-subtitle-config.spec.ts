/** Parsed shipped presets retain the calibrated native portrait subtitle defaults. */
import { readFile } from 'node:fs/promises'
import { entryListSchema } from '@deepseek-ai/cordis-plugin-include'
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import * as yaml from 'js-yaml'
import { expect, it } from 'vitest'

it.each(['creation', 'short-drama'])('provides the approved native subtitle style as a default in the %s preset', async (preset) => {
  const source = await readFile(new URL(`../../desktop-host/presets/${preset}/agent.cordis.yml`, import.meta.url), 'utf8')
  const rows = yaml.load(source, { schema: entryListSchema }) as EntryOptions[]
  const tools: unknown = rows.find(row => row.id === 'local-episode-tools')?.config
  if (!Array.isArray(tools)) throw new Error('Missing local episode tools')
  const config: unknown = (tools as EntryOptions[]).find(row => row.id === 'tool-episode-render')?.config
  expect(config).toMatchObject({
    defaultSubtitleVisual: { schema_version: 1, reference_width: 480, reference_height: 854,
      font_size_px: 46, outline_px: 1.25, center_y_ratio: 0.736747073, max_width_ratio: 0.9 },
  })
  expect(config).not.toHaveProperty('enforceSubtitleVisual')
})
