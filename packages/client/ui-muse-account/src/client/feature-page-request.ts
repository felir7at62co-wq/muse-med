/** Project explicit human navigation requests into the conversation. */

import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConversationNodeDefinitionInput, UserMessageNode } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session/surface'
import type { FeedbackConfig } from '../feedback-config.ts'
import { consoleFeaturePages } from './console-feature-pages.ts'
import type { LocalFeature, LocalFeatureId } from './feature-local-navigation.ts'

/** Dedicated Data Board preview, configured Console pages and registered native navigation. */
export type FeaturePageId = 'data-board' | 'data-board:comic' | keyof typeof consoleFeaturePages | LocalFeatureId

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    /** Destinations selected from the committed human request. */
    'muse-feature-page': readonly FeaturePageId[]
  }
}

const dataBoard = {
  topic: /数据榜|榜单|排行榜|(?:综合|漫剧)热播榜|(?:短剧|热度)排名|\b(?:data board|ranking data|(?:short[- ]drama|drama) (?:rankings?|leaderboards?))\b/iu,
  exclusions: [
    /七猫|起点|小说榜|模型榜|音乐榜|游戏榜|(?:成绩|考试|销量|销售额|球队|球员)(?:的)?(?:排名|排行|榜单)/u,
    /\b(?:music|game|sales|football|sports|model) (?:rankings?|leaderboards?)\b/iu,
    /(?:数据榜|榜单|排行榜)(?:的)?(?:采集|设置)|\b(?:data board settings|ranking (?:collection|settings))\b/iu,
  ],
}

const viewRequests = [
  /^\s*看|看(?:一?下|一?看|今日|今天|最新|本周|本月|榜单|数据榜)|(?:想|要|给我|让我)看|打开|查看|调出|点开|进入|访问|切到|切换到|展示|在哪(?:里|儿)?|怎么进/u,
  /查(?:一?下|一?查)|(?:帮我|我想|我要|请)\s*(?:查|用|找|下载|上传|打包|发布|创作|创建)/u,
  /\b(?:open|show|view|see|check|find|visit|go to|switch to|where (?:is|are|can))\b/iu,
]
const declinedRequests = [
  /(?:别|不要|不用|不必|无需|不需要|不想|暂不).{0,12}(?:看|打开|查|展示|调出|进入|切换|访问|下载|上传|发布|创建)/u,
  /\b(?:do not|don't|no need to|without)\s+(?:open|opening|show|view|see|check|visit|go to)\b/iu,
]
const implementationRequests = [
  /(?:实现|设计|开发|修改|重构|优化|修复|怎么做|如何做|测试|写个|新增|删除).{0,20}(?:页面|榜单|入口|卡片|界面|组件)|(?:代码|源码|接口|按钮|卡片|组件|样式)(?:\s*$|.{0,8}(?:改|修|怎么|的实现|测试))/u,
  /\b(?:build|implement|redesign|test|fix)\b.{0,36}\b(?:rankings?|leaderboards?|data board|card|page|component)\b/iu,
]

function containsViewRequest(text: string): boolean {
  return viewRequests.some(pattern => pattern.test(text))
}

function localMatch(feature: LocalFeature, clause: string): number {
  const alias = feature.topic === undefined ? -1 : clause.search(feature.topic)
  if (alias >= 0) return alias
  if (feature.id === 'settings:muse-account') return -1
  const name = feature.label.toLowerCase()
  const normalized = clause.trim().toLowerCase()
  const index = normalized.indexOf(name)
  const before = normalized.slice(0, index).trimEnd()
  const after = normalized.slice(index + name.length).trimStart()
  return index >= 0 && (before === '' || containsViewRequest(before))
    && /^(?:$|在哪|怎么进|where\b)/u.test(after) ? index : -1
}

/**
 * Identify every available destination requested in an affirmative clause.
 * @param content - Logged human message blocks.
 * @param pages - Page destinations supplied by the product Host.
 * @param local - Navigation registered in the current shell.
 * @returns Distinct destinations in the order in which the user requested them.
 */
export function requestedFeaturePages(content: UserMessageNode['content'], pages: FeedbackConfig,
  local: readonly LocalFeature[] = []): readonly FeaturePageId[] {
  const text = content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
    .replace(/```[\s\S]*?```|^\s*>[^\n]*|`[^`\n]*`/gmu, ' ')
    .replace(/[“"「]([^”"」\n]*)[”"」]/gu, (_quote, body: string) => containsViewRequest(body) ? ' ' : body)
  const selected = new Set<FeaturePageId>()
  for (const clause of text.split(/[。；;！？!?\n，,]+/u)) {
    if (declinedRequests.some(pattern => pattern.test(clause))
      || implementationRequests.some(pattern => pattern.test(clause))) continue
    const hasRequest = containsViewRequest(clause)
    const candidates: { id: FeaturePageId; index: number }[] = []
    const matchTopic = (id: FeaturePageId, topic: RegExp, exclusions: readonly RegExp[] = []): void => {
      const match = topic.exec(clause)
      if (match === null || (!hasRequest && match[0] !== clause.trim())
        || exclusions.some(pattern => pattern.test(clause))) return
      candidates.push({ id, index: match.index })
    }
    if (pages.dataBoardUrl !== undefined) {
      const board = /漫剧热播榜|\b(?:animated series hits|hongguo comic rankings?)\b/iu.test(clause) ? 'data-board:comic' : 'data-board'
      matchTopic(board, dataBoard.topic, dataBoard.exclusions)
    }
    const webMarket = /网页|在线|后台|管理台|\b(?:web|online|console)\b/iu.test(clause)
    const marketSubpage = /技能(?:市场|商城|商店)\s*的|\b(?:in|on) the skills? (?:marketplace|market|store)\b/iu.test(clause)
    for (const feature of local) {
      if (feature.id === 'panel:muse-market' && webMarket) continue
      const index = localMatch(feature, clause)
      if (index >= 0 && (hasRequest || feature.label.toLowerCase() === clause.trim().toLowerCase()
        || feature.topic?.exec(clause)?.[0] === clause.trim())) candidates.push({ id: feature.id, index })
    }
    const specificMarket = marketSubpage && candidates.some(candidate => candidate.id.startsWith('action:muse-market-'))
    const nativeMarket = candidates.findIndex(candidate => candidate.id === 'panel:muse-market')
    if (specificMarket && nativeMarket >= 0) candidates.splice(nativeMarket, 1)
    for (const id of Object.keys(consoleFeaturePages) as (keyof typeof consoleFeaturePages)[]) {
      if (pages.consoleUrl === undefined && id !== 'feedback') continue
      if (id === 'skill-market' && (specificMarket || nativeMarket >= 0)) continue
      const page = consoleFeaturePages[id]
      const topics = page.topic instanceof RegExp ? [page.topic] : page.topic
      for (const topic of topics) matchTopic(id, topic, 'exclusions' in page ? page.exclusions : undefined)
    }
    if (/(?:网页后台|管理台)\s*的|\b(?:in|on) the (?:Muse )?(?:web )?console\b/iu.test(clause)
      && candidates.some(candidate => candidate.id !== 'console-overview')) {
      const overview = candidates.findIndex(candidate => candidate.id === 'console-overview')
      if (overview >= 0) candidates.splice(overview, 1)
    }
    for (const { id } of candidates.sort((left, right) => left.index - right.index)) {
      if (id === 'data-board' && selected.has('data-board:comic')) continue
      if (id === 'data-board:comic') selected.delete('data-board')
      selected.add(id)
    }
  }
  return [...selected]
}

/**
 * Anchor matched feature cards to the submitted message, including on history replay.
 * @param pages - Page destinations available in the current product.
 * @param local - Read the shell's navigation registrations.
 * @returns The screen's Chat node definition.
 */
export function featurePageDefinition(pages: FeedbackConfig, local: () => readonly LocalFeature[]):
ConversationNodeDefinitionInput<readonly FeaturePageId[]> {
  return {
    kind: 'muse-feature-page',
    target: 'chat',
    match: {
      'user/message': event => event.type === 'user/message' && event.data.source.kind === 'user' && isAppendSurfaceEvent(event)
        && requestedFeaturePages(event.data.content, pages, local()).length > 0 ? { id: String(event.data.id), role: 'start' } : null,
    },
    start: (_context, { event }) => event.type === 'user/message' ? requestedFeaturePages(event.data.content, pages, local()) : [],
    update: ({ state }) => state,
    buildViewNode: ({ key, id, start, state }) => start === undefined || state === undefined || state.length === 0 ? null : ({
      key, id, target: 'chat', kind: 'muse-feature-page', anchorSeq: start.event.seq, groupTree: 'turn',
      visibility: 'visible', location: start.location, data: state,
    } satisfies ChatNode<'muse-feature-page'>),
  }
}
