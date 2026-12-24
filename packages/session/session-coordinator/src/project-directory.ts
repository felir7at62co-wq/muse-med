/** Read and select a local short-drama project for a verified Main request. */
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import type { ReviewBatchBasis } from './types.ts'

const bindingSchema = z.object({
  jubian_script_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  production_mode: z.unknown().optional(),
  project_bible: z.object({ title: z.string().trim().min(1).max(160).optional() }).optional(),
})
const maximumProjectDirectories = 64
const maximumConfigBytes = 1024 * 1024
const introduction = /^(?:(?:接下来|然后|今天)(?:要|请)?|请|麻烦|帮我|先|给|用|按|把|将|直接|无人值守|从主会话|在主会话(?:里)?|在|继续)*/u
const production = /^\s*(?:制作|生成|做|完成|派发|启动|开始|《|第)/u
const qualifiedProduction = /^(?:按|照|用|使用).{1,90}无人值守(?:制作|生成|做完|完成)/u

type ProjectDirectory = {
  readonly path: string
  readonly id: number
  readonly names: readonly string[]
  readonly productionMode?: string | undefined
}

/** Read existing configured project roots; unbound workspaces and ordinary folders are not candidates. */
async function projectDirectory(path: string): Promise<ProjectDirectory | undefined> {
  const config = join(path, 'project_config.json')
  let entry
  try { entry = await lstat(config) }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
  if (!entry.isFile() || entry.size > maximumConfigBytes || await realpath(config) !== config) {
    throw new ToolArgsError(['这个剧变项目的本地配置无法安全读取。请核对项目目录。'])
  }
  let parsed: unknown
  try { parsed = JSON.parse((await readFile(config, 'utf8')).replace(/^\uFEFF/u, '')) }
  catch (_error) { throw new ToolArgsError(['这个剧变项目的本地配置无法读取。请核对项目目录。']) }
  const binding = bindingSchema.safeParse(parsed)
  if (!binding.success) return undefined
  const title = binding.data.project_bible?.title
  return { path, productionMode: typeof binding.data.production_mode === 'string' ? binding.data.production_mode : undefined, id: binding.data.jubian_script_id,
    names: title === undefined ? [basename(path)] : [basename(path), title] }
}

/**
 * Use explicit local project names or IDs to route a new short-drama assignment without a model-supplied path.
 * A single configured child can serve an unnamed production request. Discovery never creates or binds a project.
 * @param workspace - Main's actual working directory.
 * @param message - Verified local human input before the worker relay.
 * @param previousDirectory - Earlier directory of the same task, when available.
 * @returns Canonical project root, or undefined when the request can use ordinary workspace routing.
 */
export async function shortDramaProjectDirectory(workspace: string, message: UserMessage,
  previousDirectory?: string): Promise<string | undefined> {
  if (message.source.kind !== 'user' || 'principal' in message.source) return undefined
  const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim()
  const first = text.split(/[。！？；;\n]/u, 1)[0] as string
  if (!production.test(first.replace(introduction, '')) && !qualifiedProduction.test(first)) return undefined
  const synopsis = text.slice(0, 1200)
  const ids = new Set([...synopsis.matchAll(/剧变项目[\s编号ID：:#]*(\d+)(?!\d)/giu)].map(item => item[1]))
  const titles = new Set([...synopsis.matchAll(/《([^》]{1,160})》/gu)].map(item => item[1]?.trim()))
  if (ids.size > 1 || (ids.size === 0 && titles.size > 1)) {
    throw new ToolArgsError(['请先为本次制作确认一个剧变项目。'])
  }
  const id = ids.values().next().value
  const title = titles.size === 1 ? titles.values().next().value : undefined
  const root = await realpath(workspace).catch(() => undefined)
  if (root === undefined) return undefined
  const direct = await projectDirectory(root)
  const matches = (project: ProjectDirectory): boolean => (id === undefined || String(project.id) === id)
    && (title === undefined || project.names.includes(title))
  const previousPath = previousDirectory === undefined ? undefined : await realpath(previousDirectory).catch(() => undefined)
  if (previousPath !== undefined && previousPath !== root) {
    const previous = await projectDirectory(previousPath)
    if (previous !== undefined && matches(previous)) return previousPath
  }
  if (direct !== undefined && matches(direct)) return root
  const workshop = join(root, 'short-drama')
  let children
  try { children = await lstat(workshop) }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
  if (!children.isDirectory() || await realpath(workshop) !== workshop) {
    throw new ToolArgsError(['无法安全读取当前工作区的短剧目录，请指定已核对的项目工作区。'])
  }
  const entries = await readdir(workshop, { withFileTypes: true })
  if (entries.length > maximumProjectDirectories) throw new ToolArgsError(['当前工作区的短剧目录太多，请指定一个项目工作区。'])
  const projects: ProjectDirectory[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const path = join(workshop, entry.name)
    if (await realpath(path) !== path) continue
    const project = await projectDirectory(path)
    if (project !== undefined) projects.push(project)
  }
  if (projects.length === 0) return undefined
  const candidates = projects.filter(matches)
  if (candidates.length !== 1) {
    throw new ToolArgsError(['请确认一个现有短剧项目，提供项目全名或剧变项目 ID；同名项目请提供项目目录。'])
  }
  return candidates[0]?.path
}

const requestLead = /^(?:请|麻烦|帮我|你|给我|交给你|这次|本次|先|只|都|全部|一起|直接|并行|连续|批量|无人值守|视频|成片|继续)*/u
const episodeRange = '〈范围〉'
const episodeObject = /^〈范围〉(?:的?(?:视频|成片|正片))?/u
const productionAction = /^(?:制作|生成|生产|做|出片)(?:完|好|出来|成(?!片))?/u
const productionResult = /^(?:的?(?:视频|成片|正片))?/u
const reviewOwner = /(?:我(?:本人)?|^(?:成片|正片|视频)?(?:由|交给|留给)?本人)(?:自己|亲自|来|负责|逐集|逐一|人工|最后|统一)*/u
const reviewVerb = /(?:终审|审片|验收|审(?:核)?(?:成片)?$|看(?:成片|片子)?$)/u
const reviewRecipient = /(?:终审|审片|验收)(?:由|交给|留给)?我(?:自己|来|负责)?/u
const reviewAction = new RegExp(reviewOwner.source + reviewVerb.source + '|' + reviewRecipient.source, 'u')
const addressedActor = /^(?:请|麻烦|本次|这次)*你(?:来|负责)?(?=[把将])/u
const delegation = /交由|委托|让|交给|分配|负责|代(?:做|制)|接手/u
const actionAnchor = /(?:制作|生成|生产|做|出片)(?:完|好|出来|成(?!片))?/u
const actionBeforeRange = new RegExp(actionAnchor.source + '(?:的?(?:视频|成片|正片))?(?=〈范围〉)', 'u')
const frontedRange = /^(?:[把将])?〈范围〉(?:的?(?:视频|成片|正片))?:?/u

function workClause(clause: string): string {
  return clause.replace(/(?:剧变)?项目(?:ID|编号)?[:#]?\d+(?:的(?=〈范围〉))?/giu, '')
    .replace(/(?:按照?|依照|根据)(?:现有|本项目|老|原|已有)?(?:剧本|分镜|标准|规矩|要求|流程)|(?:使用|用)[\w.-]+(?:模型)?/gu, '')
    .replace(requestLead, '')
    .replace(/^(?:按照?|依照|根据|参考|沿用)(?:现有|该|这个)?示例(?:的?(?:镜头|画面)?风格)?/u, '')
    .replace(requestLead, '')
}

function admitsWorkResult(result: string): boolean {
  const afterOutput = result.replace(productionResult, '')
  return afterOutput === '' || /^(?:我|本人|由我|交给我|给我)/u.test(afterOutput) && reviewAction.test(afterOutput)
}

function requestsEpisodeWork(clause: string, sharedTopic: boolean): boolean {
  const work = workClause(clause.replace(addressedActor, ''))
  const fronted = /^[把将]/u.test(work)
  const target = fronted ? work.slice(1) : work
  const object = episodeObject.exec(target)
  if (fronted && !object) return false
  let predicate = object ? target.slice(object[0].length).replace(/^:/u, '').replace(requestLead, '') : target
  if (fronted && addressedActor.test(clause)) {
    const context = /^(?:按照?|依照|根据|参考|沿用).+?(?=制作|生成|生产|做|出片)/u.exec(predicate)?.[0]
    if (context && !delegation.test(context) && !/请|把|将|只|再|:/u.test(context)) {
      predicate = predicate.slice(context.length)
    }
  }
  const action = productionAction.exec(predicate)
  if (!action) return false
  const rest = predicate.slice(action[0].length)
  if (object) return admitsWorkResult(rest)

  const remainingObject = rest.replace(productionResult, '')
  const directObject = episodeObject.exec(remainingObject)
  if (directObject) return admitsWorkResult(remainingObject.slice(directObject[0].length))
  return sharedTopic && !/^(?:制作|生成|生产|做)(?:完(?:成)?|好)(?:以后|之后|后)?(?:我|本人|由我)/u.test(predicate)
    && admitsWorkResult(rest)
}

function unresolvedWork(clause: string, range: string) {
  const work = workClause(clause)
  const fronted = frontedRange.exec(work)?.[0] ?? ''
  const continuation = work.slice(fronted.length)
  const action = (fronted ? actionAnchor : actionBeforeRange).exec(continuation)
  if (!action || action.index === 0) return
  const prefix = continuation.slice(0, action.index)
  const predicate = continuation.slice(action.index)
  if (prefix.length > 120 || !/^\p{Script=Han}+$/u.test(prefix) || /密钥|密码|凭据|令牌|账号/u.test(prefix)
    || delegation.test(prefix) || /先生|女士|老师|小组|团队|筹划|筹备|计划|打算|考虑|问|是否/u.test(prefix)
    || /(?:^|先)给(?!我|你)/u.test(prefix) || !requestsEpisodeWork(fronted + predicate, false)) return
  const rest = predicate.slice(action[0].length).replace(productionResult, '')
  const boundAction = fronted ? predicate.slice(0, predicate.length - rest.length) : action[0] + range
  return { prefix, action: boundAction, range }
}

type ReviewWording = { kind: 'direct' } | { kind: 'ambiguous'; prefix: string; action: string; range: string; review: string }
type BatchCandidate = { wording: ReviewWording; basis: ReviewBatchBasis & { project: number } }

const statement = /(?:(?:这|那|本|此|前|上)(?:一?(?:句|段|条)(?:话|指令|请求|委托)?|面)?|上述|以上)?/u
const example = /(?:是|作为|用作|纯属|(?:只|仅)(?:是|作|供|用于))(?:一?[个份])?(?:示例|引用|转述)(?=$|[)）]|而已|供)/u
const citedStatement = new RegExp('(?:^|[（(])' + statement.source + example.source, 'u')

function illustrativeClause(clause: string): boolean {
  return /^(?:举例|例如|比如|示例[:：]|(?:我)?(?:只是|仅仅|仅)?(?:转述|引用[:：]))/u.test(clause) || citedStatement.test(clause)
}

function personalReview(text: string, range: string): ReviewWording | undefined {
  const clauses = text.replace(/《[^》]+》/gu, '').replace(range, episodeRange).split(/[,。;!\n]|并且|然后/u).filter(Boolean)
  const scopeClause = clauses.find(clause => clause.includes(episodeRange))
  if (scopeClause === undefined || text.includes(episodeRange)) return
  const scope = clauses.indexOf(scopeClause)
  const separateTopic = /^〈范围〉:?$/u.test(workClause(scopeClause))
  let produce = false
  let review: { index: number; text: string } | undefined
  for (const [index, clause] of clauses.entries()) {
    const action = clause.replace(/按(?:现有|原|项目)?预算/gu, '')
      .replace(/(?:不是|并非|不做|不用|不要|别|无需)(?:做|走)?(?:原片|原版|1[:比]1)?复刻/gu, '')
      .replace(/(?:不用|不要|无需|不必|别|不需要|不)(?:(?:每一?集|逐集)都?)?(?:等待?(?:我)?(?:回复|确认|审片)?|(?:让)?AI(?:先|再)?(?:复审|审核|审片?)|先?审片)/giu, '')
    if (!action) continue
    if (/第[\d一二两三四五六七八九十百]+|(?:\d+集|EP\d+)|首集|样片|除外|排除|除了|(?:除|跳过|保留|留出|搁置)\d|留给其他|另[一个组]|同事|他人|别人|其他组/iu.test(action)) return
    if (/暂停|停止|停下|先停|取消|撤回|算了|改天|缓一缓|等(?:待)?我|复刻|还原|翻拍|1[:比]1|[?“”"「」『』]|能否|是否|吗$/u.test(action)
      || illustrativeClause(action)
      || /(?:先|只)(?:让|给)?(?:我)?(?:看|审|试|查|核对|统计)|(?:看|审|确认|通过).*(?:再|才)(?:做|继续|往后|生成)|(?:确定|确认|通过)后/u.test(action)) return
    if (/免费|预览|报(?:个)?价|预算|多少(?:钱|费用|单)|询价|估价|成本|再定/u.test(action)) return
    if (/(?:只|仅)(?:做|写|拟|出|准备|制定)?(?:制作)?(?:策划|规划|方案|计划|提示词|分镜清单)/u.test(action)
      || /^(?:请)?(?:交由|由|委托|让)(?!我|本人|你|Muse|剧变).*(?:制作|生成|生产|做|出片|负责)/iu.test(action)) return
    if (/已(?:经)?(?:做|制作|生成|完成|分配)|(?:做|制作|生成)(?:好|完)了|(?:交|分配)给(?!我|你)|(?:只|仅)(?:做(?!〈范围〉)|改|合并)|(?:审|看)的是/u.test(action)) return
    if (/(?:不|别|无需|禁止|取消|勿)/u.test(action) && /做|制|生成|审|看|验收|出片|并行|提交|下单|执行|开始|付费/u.test(action)) return
    produce ||= (index === scope || separateTopic && Math.abs(index - scope) === 1)
      && requestsEpisodeWork(action, separateTopic)
    if (!review) {
      const recipient = reviewAction.exec(action)?.[0]
      if (recipient) review = { index, text: recipient }
    }
  }
  if (!review) return
  if (produce) return { kind: 'direct' as const }
  if (review.index === scope) return
  const work = unresolvedWork(scopeClause, range)
  if (work && text.includes(work.action) && text.includes(work.prefix) && text.includes(review.text)) {
    return { kind: 'ambiguous', review: review.text, ...work }
  }
}

/**
 * Resolve the native project currently eligible for an ordinary personal-review batch.
 * @param cwd - Candidate project root.
 * @returns The configured project if it is available and not a replica.
 */
export async function personalReviewProject(cwd: string): Promise<ProjectDirectory | undefined> {
  const project = await projectDirectory(await realpath(cwd))
  if (!project || /reference|replica|remake|复刻/iu.test(project.productionMode ?? '')
    || String(project.id) === process.env.MUSE_REFERENCE_BODY_ONLY_PROJECT_ID) return
  return project
}

/**
 * Read the native project and range before checking the remaining work modifier.
 * @param cwd - Canonical project selected by Main.
 * @param message - Original owner instruction.
 * @returns Owner-bound project, interval and any unresolved wording. No decision is persisted.
 */
export async function reviewBatchCandidate(cwd: string, message: UserMessage): Promise<BatchCandidate | undefined> {
  if (message.source.kind !== 'user' || 'principal' in message.source) return
  const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').normalize('NFKC').replace(/[^\S\n]+/gu, '')
  if (text.length > 4000) return
  const ranges = [...text.matchAll(/(?:第|EP)?(?<!\d)(\d{1,5})集?(?:[-~—–至到])(?:第|EP)?(\d{1,5})集/giu)]
  const [range] = ranges
  if (ranges.length !== 1 || !range) return
  const firstEpisode = Number(range[1]), lastEpisode = Number(range[2])
  if (firstEpisode < 1 || firstEpisode >= lastEpisode) return
  const wording = personalReview(text, range[0])
  if (!wording) return
  const project = await personalReviewProject(cwd)
  if (!project || [...text.matchAll(/项目(?:ID|编号)?[:#]?(\d+)/giu)].some(match => Number(match[1]) !== project.id)
    || [...text.matchAll(/《[^》]+》/gu)].some(match => !project.names.includes(match[0].slice(1, -1)))) return
  return { wording, basis: { project: project.id, projectDir: project.path, firstEpisode, lastEpisode, sourceId: message.id } }
}

/**
 * Admit a personal-review batch when the owner wording already identifies the work.
 * @param cwd - Canonical project directory.
 * @param message - Original owner instruction.
 * @returns Verified project and interval for the original owner without a model check.
 */
export async function establishReviewBatch(cwd: string, message: UserMessage):
Promise<(ReviewBatchBasis & { project: number }) | undefined> {
  const candidate = await reviewBatchCandidate(cwd, message)
  return candidate?.wording.kind === 'direct' ? candidate.basis : undefined
}

/**
 * Check one candidate against the original personal-review batch (including legacy saved tasks).
 * @param cwd - Canonical project selected by Main.
 * @param message - Most recent human instruction.
 * @param episode - One requested candidate.
 * @returns Bound script number only for independent episodes awaiting personal review.
 */
export async function reviewBatchProject(cwd: string, message: UserMessage, episode: number): Promise<number | undefined> {
  if (!Number.isSafeInteger(episode)) return
  const basis = await establishReviewBatch(cwd, message)
  if (basis && episode >= basis.firstEpisode && episode <= basis.lastEpisode) return basis.project
}
