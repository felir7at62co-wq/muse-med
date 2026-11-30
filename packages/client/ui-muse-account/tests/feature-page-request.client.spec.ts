import { expect, it } from 'vitest'
import type { LocalFeature } from '../src/client/feature-local-navigation.ts'
import { requestedFeaturePages } from '../src/client/feature-page-request.ts'
import type { consoleFeaturePages } from '../src/client/console-feature-pages.ts'

const feedbackUrl = 'https://muse.example/feedback'
const dataBoardUrl = 'https://muse.example/console/data'
const consoleUrl = 'https://muse.example/console'
const pages = { feedbackUrl, dataBoardUrl, consoleUrl }

const consoleRequests = {
  'console-overview': '打开 Muse 网页后台',
  'my-scripts': '查看我认领的剧本',
  'script-library': '打开剧本库',
  'production-tasks': '查看本周制作排期',
  'jubian-projects': '看看项目列表',
  'asset-library': '查看资产库',
  'topic-trends': '打开短剧题材走势',
  'script-reserve': '看看剧本储备',
  'data-board-settings': '打开数据榜设置',
  feedback: '打开意见箱',
  'release-records': '打开镜头放行记录',
  'skill-market': '打开在线技能市场',
  'console-accounts': '打开账号管理',
  'account-usage': '打开用量报表',
  'quota-management': '打开制作组额度管理',
  'generation-records': '查看本月生成记录',
  'console-connectors': '打开连接器',
  'remote-computers': '打开我的电脑',
  'server-status': '查看服务器状态',
  'desktop-download': '下载 Muse',
} satisfies Record<keyof typeof consoleFeaturePages, string>

it.each([
  '我想看一下榜单数据',
  '帮我查一下数据榜',
  '看榜单数据',
  '请打开「数据榜」',
  '看红果的短剧榜单',
  '我先不看视频，给我看看本周榜单',
  '数据榜在哪里？',
  'Let me see the latest short-drama rankings',
  'Open the Data Board',
])('offers the Data Board for “%s”', (text) => {
  expect(requestedFeaturePages([{ type: 'text', text }], pages)).toEqual(['data-board'])
})

it('opens the requested comic ranking in the Data Board card', () => {
  const content = [{ type: 'text', text: '打开红果漫剧热播榜，也看看榜单数据' }] as const
  expect(requestedFeaturePages(content, pages)).toEqual(['data-board:comic'])
})

it.each(Object.entries(consoleRequests))('matches the %s Console destination for “%s”', (id, text) => {
  expect(requestedFeaturePages([{ type: 'text', text }], pages)).toEqual([id])
})

it('offers distinct destinations in the order requested', () => {
  const text = '先打开意见箱，再查看资产库和任务表，最后打开意见箱'
  expect(requestedFeaturePages([{ type: 'text', text }], pages)).toEqual(['feedback', 'asset-library', 'production-tasks'])
})

it('leaves project-number and shot-progress requests to the project card', () => {
  expect(requestedFeaturePages([{ type: 'text', text: '打开剧变项目 4543' }], pages)).toEqual([])
  expect(requestedFeaturePages([{ type: 'text', text: '查看剧变项目的出片进度' }], pages)).toEqual([])
})

it('offers a registered native skill market unless the user asks for the online market', () => {
  const local: LocalFeature[] = [{
    id: 'panel:muse-market',
    label: '技能市场',
    topic: /技能市场/u,
    open: () => {},
  }]
  expect(requestedFeaturePages([{ type: 'text', text: '打开技能市场' }], pages, local)).toEqual(['panel:muse-market'])
  expect(requestedFeaturePages([{ type: 'text', text: '打开在线技能市场' }], pages, local)).toEqual(['skill-market'])
  expect(requestedFeaturePages([{ type: 'text', text: '打开网页后台的技能市场' }], pages, local)).toEqual(['skill-market'])
  expect(requestedFeaturePages([{ type: 'text', text: '打开技能市场' }], pages)).toEqual(['skill-market'])
})

it('matches the name of an additional registered native destination', () => {
  const local: LocalFeature[] = [{ id: 'panel:episode-notes', label: 'Episode Notes', open: () => {} }]
  const content = [{ type: 'text', text: 'Open Episode Notes' }] as const
  expect(requestedFeaturePages(content, { feedbackUrl }, local)).toEqual(['panel:episode-notes'])
  expect(requestedFeaturePages(content, { feedbackUrl })).toEqual([])
})

it.each([
  '我们上次提到榜单数据',
  '暂时不用给我看榜单数据',
  '我想看最新版视频',
  '查看七猫小说榜单',
  '打开榜单卡片的代码改一下',
  '他说“帮我查看榜单数据”',
  '> 我想看一下榜单数据',
  '用 `打开数据榜` 当示例',
  'Don\'t open the Data Board',
  'Build a small demo for short-drama rankings',
  '我们聊过项目排期',
  '查看这个镜头的素材参考',
  '先不要打开资产库',
])('keeps “%s” as ordinary conversation', (text) => {
  expect(requestedFeaturePages([{ type: 'text', text }], pages)).toEqual([])
})

it('offers only the destinations configured by the product', () => {
  const content = [{ type: 'text', text: '查看榜单数据，打开剧本库和意见箱' }] as const
  expect(requestedFeaturePages(content, { feedbackUrl })).toEqual(['feedback'])
  expect(requestedFeaturePages(content, { feedbackUrl, dataBoardUrl })).toEqual(['data-board', 'feedback'])
  expect(requestedFeaturePages(content, { feedbackUrl, consoleUrl })).toEqual(['script-library', 'feedback'])
})
