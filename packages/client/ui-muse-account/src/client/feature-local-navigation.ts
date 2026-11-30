/** Discover conversation destinations from the shell's registered navigation entries. */

import type { Context } from '@deepseek-ai/cordis'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots'

/** Identity of a registered panel or Settings section. */
export type LocalFeatureId = `panel:${string}` | `settings:${string}` | `action:${string}` | `tab:${string}`

/** Localized navigation available in the current shell. */
export interface LocalFeature {
  readonly id: LocalFeatureId
  readonly label: string
  readonly topic?: RegExp
  readonly open: () => void
}

const synonyms: Readonly<Partial<Record<LocalFeatureId, RegExp>>> = {
  'panel:muse-market': /技能(?:市场|商城|商店|中心|广场)|\b(?:skills? (?:marketplace|market|store)|Muse skills)\b/iu,
  'panel:character-library': /(?:角色|人物|人设)库|角色(?:素材|参考图)(?:库|列表)|\b(?:character|cast) (?:library|catalog)\b/iu,
  'panel:schedules': /任务管理器|定时任务|自动化任务|计划任务|任务调度|\b(?:task manager|scheduled tasks?|scheduled jobs?|automations|recurring tasks)\b/iu,
  'settings:general': /(?:通用|常规|语言|主题|外观|快捷键|联网|网络|版本|更新)(?:设置|偏好)|(?:应用|软件|桌面端)设置|^\s*(?:打开|进入|查看)\s*设置\s*$|\b(?:general|app|language|appearance|theme|shortcut|network|update) settings\b|^\s*open settings\s*$/iu,
  'settings:models': /模型(?:设置|配置|管理|列表)|(?:模型|推理)供应商|\b(?:model (?:settings|configuration|providers?|list)|inference providers?)\b/iu,
  'settings:muse-account': /(?:Muse(?:Med)?|飞书)\s*(?:账号|账户|登录)|(?:个人|我的)账号|账号(?:设置|状态)|\b(?:Muse(?:Med)?|Feishu) (?:account|login|sign[ -]in)\b|\baccount settings\b/iu,
  'settings:jubian': /剧变(?:设置|配置|账号|账户|登录|连接|密钥|\s*(?:Admin\s*)?Token)|\bJubian (?:settings|account|connection|credentials)\b/iu,
}

const workspaceTabs = {
  files: /工作区文件|工作空间文件|工作间文件|本地文件列表|文件浏览器|\b(?:workspace files|file browser|file explorer)\b/iu,
  terminal: /(?:工作区|工作间|命令行)?终端|\b(?:terminal|command line)\b/iu,
  browser: /内置浏览器|应用内浏览器|网页浏览器|\b(?:in-app browser|web browser)\b/iu,
}

function localFeature(id: LocalFeatureId, label: string, open: () => void): LocalFeature {
  const topic = synonyms[id]
  return { id, label, open, ...(topic === undefined ? {} : { topic }) }
}

/**
 * Read navigation from the active registrations and dispatch through their owners.
 * @param ctx - Context with the slot registry and mounted layout.
 * @returns Ordered local destinations, with shortcuts taking priority over duplicate Settings entries.
 */
export function localFeatures(ctx: Context): readonly LocalFeature[] {
  const main = new Set(ctx.slots.entriesOfSlot('main').map(({ options }) => options.key))
  const panels = new Set<string>()
  const destinations: LocalFeature[] = ctx.layout.featureEntries.getSnapshot().map(entry => ({
    id: `action:${entry.id}`,
    label: entry.title(),
    topic: entry.aliases,
    open: () => {
      const current = ctx.layout.featureEntries.getSnapshot().find(candidate => candidate.id === entry.id)
      current?.open()
    },
  }))
  const tabs = ctx.get('sidebarRightTabs')
  for (const [kind, topic] of Object.entries(workspaceTabs)) {
    const guide = tabs?.get(kind)?.guide?.[0]
    if (guide === undefined) continue
    destinations.push({
      id: `tab:${kind}`,
      label: guide.title(),
      topic,
      open: () => {
        const sidebar = ctx.get('sidebarRight')
        if (sidebar?.mounted.getSnapshot() !== undefined && ctx.get('sidebarRightTabs')?.get(kind) !== undefined) sidebar.openTab(kind)
      },
    })
  }
  for (const { options } of ctx.slots.entriesOfSlot('sidebar.panellist')) {
    const id = options.id as MainPanelId | undefined
    const label = resolveSlotLabel(options.label)
    if (id === undefined || label === undefined || !main.has(id)) continue
    panels.add(id)
    destinations.push(localFeature(`panel:${id}`, label, () => {
      if (ctx.slots.entriesOfSlot('main').some(entry => entry.options.key === id)) ctx.layout.selectPanel(id)
    }))
  }
  const settings = ctx.get('settingsNavigation')
  if (settings === undefined) return destinations
  for (const { options } of ctx.slots.entriesOfSlot('settings.section')) {
    const id = options.id
    const label = resolveSlotLabel(options.label)
    if (id === undefined || label === undefined || panels.has(id) || !settings.hasSection(id)) continue
    destinations.push(localFeature(`settings:${id}`, label, () => { ctx.get('settingsNavigation')?.open(id) }))
  }
  return destinations
}
