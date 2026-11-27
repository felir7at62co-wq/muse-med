/** Background output reaches a Muse agent only through job_output, where the sign-in token and stored keys are masked. */
import { readdirSync, readFileSync } from 'node:fs'
import { parse as parseYaml } from 'yaml'
import { expect, it } from 'vitest'

interface PresetRow {
  readonly id?: string
  readonly name?: string
  readonly config?: { readonly inlineOutputBytes?: unknown }
}

const presetsDir = new URL('../presets/', import.meta.url)

function rows(preset: string): PresetRow[] {
  return parseYaml(readFileSync(new URL(`${preset}/agent.cordis.yml`, presetsDir), 'utf8'), {
    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => ({ __jsExpr: value }) }],
  }) as PresetRow[]
}

it('every preset that mounts background jobs keeps their output out of the completion notice', () => {
  const presets = readdirSync(presetsDir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
  const mounting = presets.filter(preset => rows(preset).some(row => row.name === '@deepseek-ai/dsh-tool-jobs'))
  expect(mounting.length).toBeGreaterThanOrEqual(7)
  for (const preset of mounting) {
    const jobs = rows(preset).find(row => row.name === '@deepseek-ai/dsh-tool-jobs')
    expect({ preset, inlineOutputBytes: jobs?.config?.inlineOutputBytes }).toEqual({ preset, inlineOutputBytes: 0 })
  }
})

it('the desktop masks the 剧变 token references in tool results', () => {
  const patch = readFileSync(new URL('../config/desktop.cordis.patch.yml', import.meta.url), 'utf8')
  expect(patch).toMatch(/maskCredentialRefs: \[JUBIANAI_ADMIN_TOKEN, JUBIANAI_TOKEN\]/u)
})
