/** Read and select a local short-drama project for a verified Main request. */
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'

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

function requestsEpisodeWork(clause: string): boolean {
  const target = clause.replace(/(?:剧变)?项目(?:ID|编号)?[:#]?\d+|〈范围〉/giu, '')
    .replace(/(?:按照?|依照|根据)(?:现有|本项目|老|原|已有)?(?:剧本|分镜|标准|规矩|要求|流程)|(?:使用|用)[\w.-]+(?:模型)?/gu, '')
    .replace(/^(?:请|麻烦|帮我|你|给我|交给你|这次|本次|先|只|把|将|都|全部|一起|直接|并行|连续|批量|无人值守|视频|成片|继续)*/u, '')
  return /^(?:制作|生成|生产|做|出片)(?:完|好|出来|成)?(?:视频|成片|正片)?(?:$|我|由我|交给我|给我)/u.test(target)
}

function personalReview(text: string, range: string): boolean {
  const clauses = text.replace(/《[^》]+》/gu, '').replace(range, '〈范围〉').split(/[,。;!\n]/u).filter(Boolean)
  const scope = clauses.findIndex(clause => clause.includes('〈范围〉'))
  if (scope < 0 || text.includes('〈范围〉')) return false
  const personal = /(?:我|本人)(?:自己|亲自|来|负责|逐集|逐一|人工|最后|统一)*(?:终审|审片|验收|审(?:核)?(?:成片)?$|看(?:成片|片子)?$)|(?:终审|审片|验收)(?:由|交给|留给)?我(?:自己|来|负责)?/u
  let produce = false, review = false
  for (const [index, clause] of clauses.entries()) {
    const action = clause.replace(/按(?:现有|原|项目)?预算/gu, '')
      .replace(/(?:不是|并非|不做|不用|不要|别|无需)(?:做|走)?(?:原片|原版|1[:比]1)?复刻/gu, '')
      .replace(/(?:不用|不要|无需|不必|别|不需要|不)(?:(?:每一?集|逐集)都?)?(?:等待?(?:我)?(?:回复|确认|审片)?|(?:让)?AI(?:先|再)?(?:复审|审核|审片?)|先?审片)/giu, '')
    if (!action) continue
    if (/第[\d一二两三四五六七八九十百]+|(?:\d+集|EP\d+)|首集|样片|除外|排除|除了|(?:除|跳过|保留|留出|搁置)\d|留给其他|另[一个组]|同事|他人|别人|其他组/iu.test(action)) return false
    if (/暂停|停止|停下|先停|取消|撤回|算了|改天|缓一缓|等(?:待)?我|复刻|还原|翻拍|1[:比]1|[?“”"]|能否|是否|吗$/u.test(action)
      || /(?:先|只)(?:让|给)?(?:我)?(?:看|审|试|查|核对|统计)|(?:看|审|确认|通过).*(?:再|才)(?:做|继续|往后|生成)|(?:确定|确认|通过)后/u.test(action)) return false
    if (/免费|预览|报(?:个)?价|预算|多少(?:钱|费用|单)|询价|估价|成本|再定/u.test(action)) return false
    if (/已(?:经)?(?:做|制作|生成|完成|分配)|(?:做|制作|生成)(?:好|完)了|(?:交|分配)给(?!我|你)|(?:只|仅)(?:做(?!〈范围〉)|改|合并)|(?:审|看)的是/u.test(action)) return false
    if (/(?:不|别|无需|禁止|取消|勿)/u.test(action) && /做|制|生成|审|看|验收|出片|并行|提交|下单|执行|开始|付费/u.test(action)) return false
    produce ||= Math.abs(index - scope) <= 1 && requestsEpisodeWork(action)
    review ||= personal.test(action)
  }
  return produce && review
}

/**
 * Check the original batch request and resolve its bound project, never the routing note.
 * @param cwd - Canonical project selected by Main.
 * @param message - Most recent human instruction.
 * @param episode - One requested candidate.
 * @returns Bound script number only for independent episodes awaiting personal review.
 */
export async function reviewBatchProject(cwd: string, message: UserMessage, episode: number): Promise<number | undefined> {
  if (message.source.kind !== 'user' || 'principal' in message.source || !Number.isSafeInteger(episode)) return
  const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').normalize('NFKC').replace(/[^\S\n]+/gu, '')
  if (text.length > 4000) return
  const ranges = [...text.matchAll(/(?:第|EP)?(?<!\d)(\d{1,5})集?(?:[-~—–至到])(?:第|EP)?(\d{1,5})集/giu)]
  const [range] = ranges
  if (ranges.length !== 1 || !range || Number(range[1]) < 1 || Number(range[1]) >= Number(range[2])
    || episode < Number(range[1]) || episode > Number(range[2])) return
  if (!personalReview(text, range[0])) return
  const project = await projectDirectory(await realpath(cwd))
  if (!project || /reference|replica|remake|复刻/iu.test(project.productionMode ?? '') || String(project.id) === process.env.MUSE_REFERENCE_BODY_ONLY_PROJECT_ID
    || [...text.matchAll(/项目(?:ID|编号)?[:#]?(\d+)/giu)].some(match => Number(match[1]) !== project.id)
    || [...text.matchAll(/《[^》]+》/gu)].some(match => !project.names.includes(match[0].slice(1, -1)))) return
  return project.id
}
