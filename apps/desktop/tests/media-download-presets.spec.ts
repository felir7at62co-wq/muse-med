/** Download tools belong to each creative preset and disappear with its scope; no preset loads a local Douyin downloader. */
import { readFileSync } from 'node:fs'
import { Context } from '@deepseek-ai/cordis'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import JobsLocal from '@deepseek-ai/dsh-jobs-local'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import SubprocessLocal from '@deepseek-ai/dsh-subprocess-local'
import { createScope } from '@deepseek-ai/dsh-scope'
import * as yaml from 'js-yaml'
import { expect, it } from 'vitest'
import * as Hongguo from '../../../third_party/plugins/muse-hongguo-download/src/index.js'
import * as Reverse from '../../../third_party/plugins/muse-reverse-tools/src/index.js'
import * as Fanqie from '../../../third_party/plugins/muse-fanqie-download/src/index.js'

const expressionTag = new yaml.Type('tag:yaml.org,2002:js', {
  kind: 'scalar', construct: (value: string) => ({ __jsExpr: value }),
})
const schema = yaml.DEFAULT_SCHEMA.extend([expressionTag])

interface PresetRow {
  readonly id?: string
  readonly name?: string
  readonly config?: Record<string, unknown>
}

/** Plugin rows at the top level and inside `cordis:group` rows, whose `config` lists their members. */
function pluginRows(rows: readonly PresetRow[]): PresetRow[] {
  return rows.flatMap(row => row.name === 'cordis:group' && Array.isArray(row.config) ? pluginRows(row.config) : [row])
}

it('bundles one open-engine runtime configuration under the standalone patch config', () => {
  const patch = yaml.load(readFileSync(new URL('../../../third_party/plugins/muse-hongguo-download/cordis.patch.yml', import.meta.url), 'utf8'), { schema }) as { insert: PresetRow[] }[]
  expect(patch).toHaveLength(1)
  expect(patch[0]?.insert).toHaveLength(1)
  const row = patch[0]?.insert[0]
  // Fixed 1080p has no anonymous source; auto resolves through the public web source.
  expect(row?.config?.quality).toBe('auto')
  expect(row?.config).not.toHaveProperty('legacyBackend')
  expect(Object.keys(row ?? {}).sort()).toEqual(['config', 'id', 'name'])
})

it('registers local analysis and download tools in creative scopes, leaves Douyin to the data station and keeps minimal and global scopes empty', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(Tools)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SandboxPolicy)
    await ctx.plugin(JobsLocal)
    await ctx.plugin(SubprocessLocal)
    for (const preset of ['standard', 'ptc', 'cordis', 'short-drama', 'creation', 'minimal']) {
      const rows = pluginRows(yaml.load(readFileSync(new URL(`../../desktop-host/presets/${preset}/agent.cordis.yml`, import.meta.url), 'utf8'), { schema }) as PresetRow[])
      const hongguo = rows.find(row => row.id === 'muse-hongguo-download')
      const douyin = rows.find(row => row.id === 'muse-douyin-download')
      const reverse = rows.find(row => row.id === 'muse-reverse-tools')
      const fanqie = rows.find(row => row.id === 'muse-fanqie-download')
      const key = {}
      const scope = createScope(ctx, key)
      try {
        expect(douyin, preset).toBeUndefined()
        if (preset === 'minimal') {
          expect(hongguo).toBeUndefined()
          expect(reverse).toBeUndefined()
          expect(fanqie).toBeUndefined()
        } else {
          expect(hongguo?.name, preset).toBe('muse-hongguo-download')
          expect(hongguo?.config?.quality, preset).toBe('auto')
          expect(hongguo?.config).not.toHaveProperty('legacyBackend')
          if (preset === 'creation') expect(reverse, preset).toBeUndefined()
          else expect(reverse?.name, preset).toBe('muse-reverse-tools')
          expect(fanqie?.name, preset).toBe('muse-fanqie-download')
          expect(fanqie?.config?.pythonExecutable, preset).toEqual({ __jsExpr: "process.env.MUSE_FANQIE_PYTHON_PATH || process.env.MUSE_HONGGUO_PYTHON_PATH || ''" })
          await scope.ctx.plugin(Hongguo, { sourceMode: 'legacy', signTokenEnv: 'MUSE_HONGGUO_SIGN_TOKEN' })
          await scope.ctx.plugin(Reverse)
          await scope.ctx.plugin(Fanqie)
        }
        expect(ctx.tools.schemas(key).map(tool => tool.name), preset).toEqual(preset === 'minimal' ? [] : [
          'hongguo_download_info', 'hongguo_download', 'hongguo_download_task', 'hongguo_merge',
          'reverse_skill', 'reverse_analyze', 'fanqie_search', 'fanqie_download_info', 'fanqie_download',
        ])
        expect(ctx.tools.schemas()).toEqual([])
      } finally {
        await scope.dispose()
      }
      expect(ctx.tools.schemas(key)).toEqual([])
    }
  } finally {
    await ctx.fiber.dispose()
  }
})
