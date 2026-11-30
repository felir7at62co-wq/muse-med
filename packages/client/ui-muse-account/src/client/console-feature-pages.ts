/** Muse Console destinations for requests made in the conversation. */

interface ConsoleFeaturePage {
  readonly path: `/console${string}`
  readonly titleKey: `consoleFeature.${string}`
  readonly topic: RegExp | readonly RegExp[]
  readonly exclusions?: readonly RegExp[]
  readonly audience?: 'admin'
}

/** Stable product routes and the phrases used to ask for them. */
export const consoleFeaturePages = {
  'console-overview': {
    path: '/console',
    titleKey: 'consoleFeature.overview',
    topic: /网页后台|Web\s*后台|Muse(?:Med)?\s*后台|管理后台|管理台(?:首页|总览)|\b(?:Muse(?:Med)?\s+(?:web\s+)?console|console (?:home|overview))\b/iu,
  },
  'my-scripts': {
    path: '/console/scripts?claimed=me',
    titleKey: 'consoleFeature.myScripts',
    topic: /我的剧本(?!库)|(?:我|自己)(?:认领|领取)(?:的)?剧本|\b(?:my scripts|scripts I claimed)\b/iu,
  },
  'script-library': {
    path: '/console/scripts',
    titleKey: 'consoleFeature.scriptLibrary',
    topic: /剧本库|剧本工坊|(?:剧本|分集)转写|已定稿(?:的)?剧本|\b(?:script library|script workshop|script transcripts?|finalized scripts?)\b/iu,
  },
  'production-tasks': {
    path: '/console/tasks',
    titleKey: 'consoleFeature.tasks',
    topic: /任务表|(?:剧集|短剧|项目|制作|出片)排期|制作任务(?:表|列表)?|\b(?:production (?:tasks?|schedule|board)|task board|shooting schedule)\b/iu,
  },
  'jubian-projects': {
    path: '/console/projects',
    titleKey: 'consoleFeature.projects',
    topic: /项目列表|项目管理|剧变项目(?:列表|管理)?|(?:我的|所有)项目|\b(?:project (?:list|management)|(?:my|all|Jubian) projects)\b/iu,
    exclusions: [
      /(?:剧变|项目|script\s*id|project)\s*(?:项目|编号|id|号|#)?\s*[:：]?\s*#?\d+|\d+\s*号?项目/iu,
      /出片|生成进度|分镜进度|镜头进度|\b(?:progress|completed shots?)\b/iu,
    ],
  },
  'asset-library': {
    path: '/console/assets',
    titleKey: 'consoleFeature.assets',
    topic: [
      /(?:项目)?(?:资产|素材)库|项目(?:资产|素材)(?:列表)?|角色资产|场景资产/u,
      /\b(?:asset library|project assets|character assets|scene assets|media library)\b/iu,
    ],
  },
  'topic-trends': {
    path: '/console/data?view=topics',
    titleKey: 'consoleFeature.topicTrends',
    topic: /题材(?:走势|趋势|数据|热度)|(?:熟龄向|短剧|漫剧)题材|\b(?:topic|theme|genre) trends?\b/iu,
  },
  'script-reserve': {
    path: '/console/data?view=reserve',
    titleKey: 'consoleFeature.scriptReserve',
    topic: /剧本储备|储备剧本|剧本选题储备|\b(?:script reserve|script backlog|reserved scripts?)\b/iu,
  },
  'data-board-settings': {
    path: '/console/data?view=settings',
    titleKey: 'consoleFeature.dataBoardSettings',
    topic: /(?:数据榜|榜单|数据站)(?:的)?(?:设置|采集设置)|(?:榜单|题材)采集(?:状态|设置)|\b(?:data board settings|ranking (?:collection|settings))\b/iu,
    audience: 'admin',
  },
  feedback: {
    path: '/console/feedback',
    titleKey: 'consoleFeature.feedback',
    topic: /意见箱|意见反馈|(?:Muse(?:Med)?|产品|功能)反馈|\b(?:feedback (?:box|page|portal)|(?:Muse(?:Med)?|product) feedback)\b/iu,
  },
  'release-records': {
    path: '/console/releases',
    titleKey: 'consoleFeature.releases',
    topic: /放行记录|放行历史|(?:项目|镜头|分镜)放行(?:清单|记录)|\b(?:release records|approval records|release approval history)\b/iu,
  },
  'skill-market': {
    path: '/console/skills',
    titleKey: 'consoleFeature.skills',
    topic: /技能(?:市场|商城|商店|中心|广场)|\b(?:skill(?:s)? (?:marketplace|market|store)|Muse skills)\b/iu,
  },
  'console-accounts': {
    path: '/console/admin',
    titleKey: 'consoleFeature.accounts',
    topic: /(?:后台|管理台)账号|账号管理|账户管理|用户管理|账号列表|\b(?:account management|user administration|console accounts|account directory)\b/iu,
    audience: 'admin',
  },
  'account-usage': {
    path: '/console/usage',
    titleKey: 'consoleFeature.usage',
    topic: [
      /(?:我的|个人|本月|账号|团队|模型|生成|组织)用量|(?:用量|花费)(?:统计|报表|账单|明细)|(?:已用|剩余|消费)额度/u,
      /(?:生成|模型|团队|组织|我(?:的)?)花费|(?:查看|看看|打开)用量\s*$/u,
      /\b(?:my usage|account usage|usage report|generation spend|model spend|team spend|billing breakdown)\b/iu,
    ],
  },
  'quota-management': {
    path: '/console/quota',
    titleKey: 'consoleFeature.quota',
    topic: [
      /(?:额度|配额|用量)(?:的)?管理|(?:组员|小组|团队|制作组)(?:额度|配额)|(?:额度|配额)(?:分配|设置)|(?:查看|看看|打开)(?:额度|配额)\s*$/u,
      /\b(?:quota (?:management|allocation)|manage quotas|team quotas|budget allocation)\b/iu,
    ],
  },
  'generation-records': {
    path: '/console/records',
    titleKey: 'consoleFeature.records',
    topic: /生成记录|模型调用(?:记录|日志|历史)|调用明细|\b(?:generation (?:records|logs|history)|model invocation (?:records|logs)|model call logs)\b/iu,
    audience: 'admin',
  },
  'console-connectors': {
    path: '/console/connectors',
    titleKey: 'consoleFeature.connectors',
    topic: /连接器|(?:已接入|已连接)(?:的)?服务|\b(?:connected services|Muse connectors|connectors? (?:page|catalog|settings))\b/iu,
  },
  'remote-computers': {
    path: '/console/computers',
    titleKey: 'consoleFeature.computers',
    topic: /我的电脑|远程电脑|远程桌面|设备列表|在线(?:电脑|设备)|\b(?:my computers|remote computers|remote desktop|device list)\b/iu,
  },
  'server-status': {
    path: '/console/server',
    titleKey: 'consoleFeature.server',
    topic: /服务(?:器)?状态|服务运行状况|部署状态|\b(?:server status|service health|deployment status|Muse status)\b/iu,
    audience: 'admin',
  },
  'desktop-download': {
    path: '/console/download',
    titleKey: 'consoleFeature.download',
    topic: [
      /下载\s*Muse(?:Med)?|Muse(?:Med)?\s*(?:桌面端|客户端)?下载|桌面端下载/iu,
      /\b(?:download Muse(?:Med)?|Muse(?:Med)? desktop download|desktop installer)\b/iu,
    ],
  },
} as const satisfies Readonly<Record<string, ConsoleFeaturePage>>
