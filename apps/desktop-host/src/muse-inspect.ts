/** Inspect a settled Muse CLI profile without starting an Agent or probing a remote service. */
import { lstat } from 'node:fs/promises'
import { FiberState, type Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-muse-account'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-tools'
import type { MuseConfiguration } from './muse-inventory.ts'
import { museDefaultModel, musePolicySupported } from './muse-session.ts'

type Model = { readonly provider: string; readonly model: string }
type Request = MuseConfiguration & {
  readonly kind: 'doctor' | 'skills' | 'tools' | 'models' | 'mcp'
  readonly cwd: string
  readonly preset: string
  /** Only the CLI's isolated local provider set may enumerate skills. Otherwise skip discovery. */
  readonly localSkillSourcesOnly?: boolean | undefined
  /** Check for a local sign-in file by metadata only. Omission leaves login unchecked. */
  readonly sessionFile?: string | undefined
  /** Whether the launcher found its local document runtime manifest. No tool is executed here. */
  readonly primaryAvailable?: boolean | undefined
}

type Result = { ok: boolean; lines: readonly string[]; data: object }
type PresetScope = Awaited<ReturnType<Context['agentPresets']['acquireScope']>>['key']

/** User-configured labels are printed in both terminal and machine output. Never copy arbitrary config strings. */
function label(value: string): string {
  return /^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,199}$/u.test(value) && !/^sk[-_]/iu.test(value) ? value : '〈已隐藏〉'
}

function field(row: unknown, key: string): unknown {
  return row && typeof row === 'object' && Object.hasOwn(row, key) ? Reflect.get(row, key) : undefined
}

async function loginState(file: string | undefined) {
  if (!file) return 'unchecked'
  try {
    const info = await lstat(file)
    return info.isFile() && info.size > 0 ? 'present' : 'unreadable'
  } catch (error) {
    return field(error, 'code') === 'ENOENT' ? 'absent' : 'unreadable'
  }
}

const loginLabels = {
  absent: '本机未发现登录记录。需要账号服务时请在 Muse 设置中登录。',
  present: '发现本机登录记录，有效性和权限未核验。',
  unreadable: '无法确认本机登录记录，请检查 Muse 账户设置。',
  unchecked: '未检查登录记录。',
}

/** Model discovery can resolve keys or contact a provider. Only read IDs in redacted local settings. */
function modelInventory(ctx: Context, request: Request) {
  // An unknown persisted selection must not inherit a model from the temporary inspection Host.
  if (Object.hasOwn(request, 'defaultModel')) {
    const project = (entry: Model): Model => ({ provider: label(entry.provider), model: label(entry.model) })
    const models = request.models?.map(project) ?? null
    return {
      source: 'profile', default: request.defaultModel ? project(request.defaultModel) : null,
      models, providers: models && [...new Set(models.map(entry => entry.provider))].sort(), accountCatalog: 'unchecked',
    }
  }
  const llm = ctx.get('llm')
  const settings = ctx.get('settings')?.describe({ redactSecrets: true })
  const byName = new Map<string, unknown>(settings?.map(row => [row.ns, row.value]))
  const selection = ctx.get('agentDefaultModel') ? museDefaultModel(ctx) : undefined
  const providers = llm?.listProviders().filter(row => row.selectable !== false).map(row => label(row.id)).sort()
  const configured = new Map<string, Model>()
  const add = ({ provider, model }: Model) => {
    configured.set(JSON.stringify([provider, model]), { provider: label(provider), model: label(model) })
  }
  for (const model of request.models ?? []) add(model)
  for (const route of llm?.listConfigurableProviders() ?? []) {
    let row = byName.get(route.settingsNs)
    for (const key of route.settingsPath) row = field(row, key)
    const models = field(row, 'models')
    if (!Array.isArray(models)) continue
    for (const model of models) {
      const id = field(model, 'id')
      if (typeof id === 'string') add({ provider: route.provider, model: id })
    }
  }
  return {
    source: 'host',
    default: selection ? { provider: label(selection.provider), model: label(selection.model) } : null,
    models: settings || request.models ? [...configured.values()] : null,
    providers: providers ?? null, accountCatalog: 'unchecked',
  }
}

function mcpInventory(request: Request) {
  return request.mcpServers?.map(server => ({ name: label(server.name), enabled: server.enabled, connection: 'unchecked' })) ?? null
}

function toolInventory(ctx: Context, scope: PresetScope) {
  const registry = ctx.get('tools')
  if (!registry) return null
  return registry.definitions(scope).map(({ name }) => ({
    name: label(name), conditional: registry.executable(name, scope) === undefined,
  })).sort((a, b) => a.name.localeCompare(b.name))
}

async function skillInventory(ctx: Context, request: Request, scope: PresetScope) {
  const registry = ctx.get('skills')
  if (!registry) return { status: 'missing', skills: null } as const
  // snapshot() consults every provider. Never run it against a live account or an unverified provider set.
  if (!request.localSkillSourcesOnly || ctx.get('museAccount')) return { status: 'unchecked', skills: null } as const
  try {
    const view = await registry.snapshot({ cwd: request.cwd, scope })
    const skills = view.skills.map(({ name, source, invocation }) => ({
      name: label(name), source: label(source),
      modelInvocable: invocation.modelInvocable, userInvocable: invocation.userInvocable,
    }))
    return { status: view.complete ? 'complete' : 'partial', skills } as const
  } catch (_error) {
    // A provider error can carry paths. Preserve the failure separately from an empty catalog.
    return { status: 'failed', skills: null } as const
  }
}

const skillLabels = {
  missing: '缺少技能服务，请检查 Muse 运行配置。',
  unchecked: '未隔离联网技能源，已跳过目录读取。',
  complete: '本机技能',
  partial: '目录不完整，请检查本机技能目录的访问权限。',
  failed: '本机技能目录读取失败，请检查技能目录配置。',
}
const companyNotice = '公司技能目录、版本和任务绑定未联网核验。'
const modelNotice = '仅显示本机配置。账号模型、权限和报价未核验。'
const mcpNotice = '仅读取配置，未启动或连接 MCP 服务。'

function failure(kind: Request['kind'], reason: string, line: string): Result {
  return { ok: false, lines: [line], data: { kind, reason } }
}

async function inspectScope(ctx: Context, request: Request, scope: PresetScope, preset: string): Promise<Result> {
  const { kind } = request
  if (kind === 'tools') {
    const tools = toolInventory(ctx, scope)
    if (!tools) return failure(kind, 'missing-tools', '缺少工具服务，请检查 Muse 运行配置。')
    return { ok: true, data: { kind, preset, tools }, lines: [
      `已注册工具 · ${tools.length} 项，调用条件和权限随任务核验。`,
      ...tools.map(row => row.name + (row.conditional ? '  按条件启用' : '')),
    ] }
  }
  const skills = await skillInventory(ctx, request, scope)
  const skillLine = skillLabels[skills.status] + (skills.skills === null ? '' : ` · ${skills.skills.length} 项`)
  if (kind === 'skills') {
    return { ok: skills.status === 'complete', data: { kind, preset, ...skills, companyCatalog: 'unchecked' },
      lines: [skillLine, companyNotice, ...(skills.skills ?? []).map(item =>
        `${item.name}  ${item.source}${item.modelInvocable ? '' : '  模型不可调用'}`)] }
  }
  const tools = toolInventory(ctx, scope)
  const missingTools = tools && ['read', 'write', 'skill'].filter(name => !tools.some(tool => tool.name === name))
  const missingServices = (['sessionController', 'workspaceRegistry', 'sessionPersistence', 'sessionTitle', 'sessions', 'sessionProjections',
    'approval', 'sandboxPolicy', 'agents', 'agentDefaultModel', 'llm', 'tools', 'skills'] as const)
    .filter(name => !ctx.get(name))
  const policySupported = musePolicySupported(ctx)
  const account = await loginState(request.sessionFile)
  const models = modelInventory(ctx, request)
  const servers = mcpInventory(request)
  // A saved desktop sign-in can supply routes on demand. Never contact it to fill an offline inventory.
  const dialogue = account === 'present' ? 'account' : account !== 'absent' || !models.models ? 'unchecked'
    : models.models.length ? 'profile' : 'missing'
  const primaryRuntime = request.primaryAvailable === undefined ? 'unchecked' : request.primaryAvailable ? 'present' : 'missing'
  const ok = !missingServices.length && policySupported
    && dialogue !== 'missing' && account !== 'unreadable' && primaryRuntime !== 'missing'
    && (models.source === 'profile' ? models.models !== null && servers !== null : models.default !== null)
    && missingTools?.length === 0
    && skills.status === 'complete' && skills.skills.length > 0
  return { ok, data: {
    kind, preset, account, dialogue, primaryRuntime, policySupported, missingServices, missingTools, tools: tools?.length ?? null,
    skills: { status: skills.status, count: skills.skills?.length ?? null, companyCatalog: 'unchecked' },
    models, mcp: servers,
  }, lines: [
    `Muse 本机配置 · ${ok ? '检查通过' : '有缺项'}`, `会话预设  ${preset}`, loginLabels[account],
    ...missingServices.length ? [`缺少服务  ${missingServices.join('、')}`] : [],
    ...dialogue === 'missing' ? ['尚无可用的对话配置。请在 Muse 登录或配置独立的 CLI 模型。'] : [],
    ...primaryRuntime === 'missing' ? ['未找到桌面文档运行包，部分文件工具可能不可用。'] : [],
    ...policySupported ? [] : ['请检查默认沙箱的写入范围和审批设置。'],
    ...missingTools?.length ? [`未注册工具  ${missingTools.join('、')}`] : [],
    ...tools ? [`已注册工具 · ${tools.length} 项，调用时仍需权限检查。`] : [],
    skillLine, ...skills.skills?.length === 0 ? ['未找到本机技能，请检查技能目录。'] : [], companyNotice,
    models.default ? `默认模型  ${models.default.provider} / ${models.default.model}` : '未核实本机默认模型。',
    ...models.models === null ? ['无法静态确认模型配置。'] : [],
    modelNotice, servers === null ? '未检查 MCP 配置。' : `MCP 已配置 ${servers.length} 项，连接未验证。`,
  ] }
}

async function inspectProfile(ctx: Context, request: Request): Promise<Result> {
  const { kind } = request
  if (kind === 'mcp') {
    const servers = mcpInventory(request)
    return servers === null ? failure(kind, 'mcp-unchecked', '无法静态确认 MCP 配置，请检查 Muse CLI 配置。')
      : { ok: true, data: { kind, servers }, lines: [`MCP 配置 · ${servers.length} 项`, mcpNotice,
        ...servers.map(row => `${row.name}  ${row.enabled ? '已启用' : '已停用'}`)] }
  }
  if (kind === 'models') {
    const inventory = modelInventory(ctx, request)
    const selected = inventory.default
    return { ok: inventory.providers !== null && inventory.models !== null, data: { kind, ...inventory }, lines: [modelNotice,
      selected ? `默认模型  ${selected.provider} / ${selected.model}` : '未核实本机默认模型。',
      ...inventory.source === 'profile' ? [] : [
        inventory.providers === null ? '模型服务未加载。' : `已注册路由  ${inventory.providers.join('、') || '无'}`],
      inventory.models === null ? '无法静态确认模型配置。' : `本机配置的模型 · ${inventory.models.length} 项`,
      ...(inventory.models ?? []).map(row => `${row.provider} / ${row.model}`)] }
  }
  const presets = ctx.get('agentPresets')
  if (!presets) return failure(kind, 'missing-registry', '缺少 Muse 预设服务，请检查 CLI 运行配置。')
  let scope: Awaited<ReturnType<typeof presets.acquireScope>>
  let preset: string
  try {
    const resolved = await presets.resolveForCreation(request.preset)
    if (resolved.id !== request.preset) return failure(kind, 'preset-mismatch', '预设与 CLI 配置不一致，请核对当前 Muse 预设。')
    if (resolved.broken !== undefined) {
      const view = (await presets.compositionInventory()).find(row => row.id === resolved.id)
      const inactive = view?.rows.flatMap(row => row.enabled === true && row.entryId && row.fiberState !== undefined
        && row.fiberState !== FiberState.ACTIVE ? [label(row.entryId)] : []) ?? []
      return { ok: false, data: { kind, reason: 'broken-preset', inactive },
        lines: ['Muse 预设有未加载的插件，请检查 CLI 运行配置。', ...inactive.map(name => `未启动  ${name}`)] }
    }
    preset = resolved.id
    scope = await presets.acquireScope(preset)
  } catch (_error) {
    // Loader diagnostics can include private paths or plugin configuration.
    return failure(kind, 'unavailable-preset', '无法使用指定的 Muse 预设，请检查 CLI 运行配置。')
  }
  await using lease = scope
  return await inspectScope(ctx, request, lease.key, label(preset))
}

/**
 * Read local diagnostics after profile startup. The caller owns the Host and must isolate online providers before skill discovery.
 * @param ctx - Settled CLI Host, outside plugin activation.
 * @param request - Requested report, selected preset, workspace and optional local observations.
 * @returns Console lines and matching safe JSON. Success covers local checks only. No Session or tool call is created.
 */
export async function inspectMuse(ctx: Context, request: Request): Promise<Result> {
  try {
    return await inspectProfile(ctx, request)
  } catch (_error) {
    // Host diagnostics and disposal failures may contain unredacted configuration.
    return failure(request.kind, 'inspection-failed', '本机检查未完成，请核对 Muse 的运行配置。')
  }
}
