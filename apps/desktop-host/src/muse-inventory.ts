/** Static CLI configuration. The diagnostic Host runs in its own home, without evaluating user patches. */
import { lstatSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { z } from 'zod'
import { desktopProductPatches } from './muse-composition.ts'

type Model = { readonly provider: string; readonly model: string }
type Server = { readonly name: string; readonly enabled: boolean }

/** An empty array means no static entries. An explicit undefined means the value could not be established. */
export interface MuseConfiguration {
  readonly mcpServers?: readonly Server[] | undefined
  readonly models?: readonly Model[] | undefined
  readonly defaultModel?: Model | undefined
}

// Only supply patch targets. Values from a transient Host are not persisted user selections.
const targets = [
  { id: 'agent-default-model', name: '@deepseek-ai/dsh-agent-default-model' },
  { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai' },
  { id: 'llm-deepseek', name: '@deepseek-ai/dsh-llm-deepseek-api-key' },
  { id: 'mcp-manager', name: '@deepseek-ai/dsh-mcp-manager' },
]
const identifier = z.string().regex(/^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,199}$/u).refine(id => !/^sk[-_]/iu.test(id))
const serverName = identifier.refine(id => /^[A-Za-z0-9_-]{1,32}$/u.test(id))
const modelRow = z.object({ id: identifier })
const provider = z.object({ models: z.array(modelRow) })
const providers = z.object({ providers: z.record(identifier, provider) })
const selected = z.object({ provider: identifier, model: identifier })
const managed = z.object({ servers: z.record(serverName, z.object({ enabled: z.boolean().default(true) })) })
const client = z.object({ serverName })
const plugin = z.object({
  name: z.string(), config: z.unknown().optional(), disabled: z.unknown().optional(), group: z.boolean().nullish(),
})
type Row = z.infer<typeof plugin>

/** Refuse symlinked files and directories rather than following a patch outside the CLI home. */
function layer(home: string, ...directories: string[]) {
  let folder = home
  for (const directory of ['', ...directories]) {
    folder = join(folder, directory)
    const info = lstatSync(folder, { throwIfNoEntry: false })
    if (!info) return []
    if (!info.isDirectory()) return undefined
  }
  const file = join(folder, 'cordis.patch.yml')
  const info = lstatSync(file, { throwIfNoEntry: false })
  if (!info) return []
  return info.isFile() ? loadOverlayPatches('muse', file) : undefined
}

function rowsOf(entries: unknown): Row[] {
  return z.array(plugin).parse(entries).flatMap(row => row.group || row.name === 'cordis:group'
    || row.name === '@deepseek-ai/cordis-plugin-group' ? rowsOf(row.config) : [row])
}

function readModels(rows: Row[]): Model[] | undefined {
  const result = new Map<string, Model>()
  for (const row of rows) {
    if (row.name !== '@deepseek-ai/dsh-llm-pi-ai' && row.name !== '@deepseek-ai/dsh-llm-deepseek-api-key') continue
    if (row.disabled === true || row.config === undefined) continue
    if (row.disabled != null && row.disabled !== false) return undefined
    const source = row.name === '@deepseek-ai/dsh-llm-pi-ai' ? row.config : { providers: { 'deepseek-official': row.config } }
    const parsed = providers.safeParse(source)
    if (!parsed.success) return undefined
    for (const [key, profile] of Object.entries(parsed.data.providers)) {
      for (const { id } of profile.models) result.set(`${key}/${id}`, { provider: key, model: id })
    }
  }
  return [...result.values()]
}

function readServers(rows: Row[]): Server[] | undefined {
  const result: Server[] = []
  for (const row of rows) {
    if (row.name !== '@deepseek-ai/dsh-mcp-client' && row.name !== '@deepseek-ai/dsh-mcp-manager') continue
    if (row.disabled != null && typeof row.disabled !== 'boolean') return undefined
    if (row.name === '@deepseek-ai/dsh-mcp-client') {
      const parsed = client.safeParse(row.config)
      if (!parsed.success) return undefined
      result.push({ name: parsed.data.serverName, enabled: !row.disabled })
    } else if (row.config !== undefined) {
      const parsed = managed.safeParse(row.config)
      if (!parsed.success) return undefined
      for (const [name, server] of Object.entries(parsed.data.servers)) {
        result.push({ name, enabled: !row.disabled && server.enabled })
      }
    }
  }
  return result
}

/**
 * Read literal IDs and enablement from the CLI profile and home overlays. No plugin, command or YAML expression runs.
 * @param cliHome - Absolute Muse CLI home, independent of the transient diagnostic Host.
 * @returns Configured model and MCP names only. An unreadable layer invalidates the report, while
 * an expression in a projected field leaves only that inventory or selection unverified.
 */
export function inspectConfiguration(cliHome: string): MuseConfiguration {
  const unchecked = { mcpServers: undefined, models: undefined, defaultModel: undefined }
  if (!isAbsolute(cliHome)) return unchecked
  try {
    const profile = layer(cliHome, 'profiles', 'muse')
    const home = layer(cliHome)
    if (!profile || !home) return unchecked
    const product = desktopProductPatches().filter(row => targets.some(target => target.id === row.id))
    const rows = rowsOf(composeEntries([[{ insert: targets }], profile, home, product]))
    const defaults = rows.filter(row => row.name === '@deepseek-ai/dsh-agent-default-model' && row.disabled !== true)
    const row = defaults.length === 1 ? defaults[0] : undefined
    const current = row && !row.disabled ? selected.safeParse(row.config) : undefined
    return { mcpServers: readServers(rows), models: readModels(rows), defaultModel: current?.data }
  } catch (_error) {
    // DSH's parse failures can quote private YAML. Keep the affected inventories unknown.
    return unchecked
  }
}
