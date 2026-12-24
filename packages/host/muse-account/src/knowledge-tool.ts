/**
 * Company knowledge uses the same caller classification as console reads. Other origins see only explicitly
 * company-wide material and may not traverse relationships.
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { callBotOf } from './call-labels.ts'
import { MuseConsoleError, type MuseConsoleClient } from './console.ts'
import { CONSOLE_FAILURES, notThePersonsTurn, turnOf, type ConsoleAsker } from './console-tools.ts'

/** The tool's name. */
export const KNOWLEDGE_TOOL = 'muse_kb'

/** Each `do` and the console read it is. */
const READS = { search: 'knowledge.list', read: 'knowledge.read', links: 'knowledge.links' } as const
/** One `do` of the tool. */
export type KnowledgeDo = keyof typeof READS
const DOS = Object.keys(READS) as KnowledgeDo[]
const isDo = (value: unknown): value is KnowledgeDo => typeof value === 'string' && Object.hasOwn(READS, value)

/** Turns that read with the account's own rights; every other turn, an unplaced one included, reads only company-wide pages. */
export const ACCOUNT_TURNS: ReadonlySet<ConsoleAsker | 'unknown'> = new Set<ConsoleAsker | 'unknown'>(['desktop', 'owner', 'own-schedule', 'account', 'room'])

/** Longest search words and ids the tool passes on; the console cuts search words at 100 characters itself. */
const MAX_TEXT = 200

const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue
const fieldsOf = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {})

/**
 * The console arguments of one call, or the line that says what was wrong with it.
 * @param doName - The read.
 * @param args - The tool's arguments.
 * @returns The arguments for the console read, or a refusal sentence.
 */
function requestOf(doName: KnowledgeDo, args: Record<string, unknown>): Record<string, string | number> | string {
  const out: Record<string, string | number> = {}
  const text = (key: string, as = key): string | undefined => {
    const value = args[key]
    if (value === undefined) return undefined
    if (typeof value !== 'string' || value.trim() === '' || value.length > MAX_TEXT) return `${key} 要写 1 到 ${MAX_TEXT} 个字。`
    out[as] = value.trim()
    return undefined
  }
  const whole = (key: string, as = key): string | undefined => {
    const value = args[key]
    if (value === undefined) return undefined
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return `${key} 要写不小于 0 的整数。`
    out[as] = value
    return undefined
  }
  const problems = doName === 'search' ? [text('q'), text('source'), text('cursor'), whole('doc_from')]
    : doName === 'read' ? [args.page === undefined ? 'read 要写 page：search 返回的 id。' : text('page'), whole('from')]
      : [text('node'), text('q'), text('kind'), whole('limit')]
  return problems.find(problem => problem !== undefined) ?? out
}

/**
 * Mount `muse_kb`.
 * @param ctx - Tool scope; `museSpend` is read for who is asking.
 * @param client - Console calls with the saved Muse sign-in.
 */
export function mountMuseKnowledgeTool(ctx: Context, client: MuseConsoleClient): void {
  ctx.tools.register(defineTool({
    name: KNOWLEDGE_TOOL,
    description: '查询公司知识库的规则、剧目、文档和关系。'
      + 'do 填 search 按字找（q；source 只看一个来源；翻页时把上次回包的 docsNext 填进 doc_from、剧的 next 填进 cursor）；'
      + 'read 读一页正文（page 填 search 返回的 id；长文按回包的 more 填 from 接着读）；'
      + 'links 看公司图里的一个点和它的邻居（node 填点的 id，或用 q、kind 找点）。'
      + '本人可按管理台权限读取。子代理或来源不明的请求只查全员可见的页面，不可用 links。提交知识建议请用 muse_console_change。'
      + '带 notice 的页照它说的做；body 为空、带 exam 的是在考的剧，不要想办法绕过去。',
    parameters: {
      do: { type: 'string', required: true, enum: DOS, description: 'search、read 或 links。' },
      q: { type: 'string', description: 'search、links：要找的字。' },
      source: { type: 'string', description: 'search：只看一个来源，填回包 sources 里的 id。' },
      cursor: { type: 'string', description: 'search：剧的下一页，填上次回包的 next。' },
      doc_from: { type: 'integer', description: 'search：文档的下一页，填上次回包的 docsNext。' },
      page: { type: 'string', description: 'read：页的 id，如 rule-platform、drama-12、doc-…。' },
      from: { type: 'integer', description: 'read：长文从第几个字接着读，填上次回包的 more。' },
      node: { type: 'string', description: 'links：点的 id，如 drama:12、doc-…。' },
      kind: { type: 'string', description: 'links：只找一种点，如 page、drama、person。' },
      limit: { type: 'integer', description: 'links：最多返回几个，默认 50，最多 200。' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: `知识库 · ${args.do}`, kind: 'read' }),
    async execute(args, exec): Promise<JsonValue> {
      const reading: unknown = args.do
      if (!isDo(reading)) return { state: 'refused', guidance: 'do 只能是 search、read 或 links。' }
      const who = turnOf(ctx, exec)
      const company = !ACCOUNT_TURNS.has(who)
      if (company && reading === 'links') {
        return notThePersonsTurn('看公司图的关系', '公司图没有给出。', '全员能读的页照样能用 search 和 read 读。')
      }
      const request = requestOf(reading, args)
      if (typeof request === 'string') return { state: 'refused', guidance: request }
      try {
        const account = who === 'desktop' ? await client.forDesktop(exec.signal) : client
        const answer = await account.ability(READS[reading], company ? { ...request, audience: 'company' } : request, { bot: callBotOf(ctx, exec.agent?.id) })
        if (who === 'desktop' && turnOf(ctx, exec) !== 'desktop') return notThePersonsTurn('读取知识库', '没有返回数据。')
        // The console answers a read as `{ version, at, do, result }`. One without the company-wide reading ignores
        // `audience` and answers with the account's rights, so only a `result` that says it was narrowed is shown.
        if (company && fieldsOf(fieldsOf(answer).result).audience !== 'company') {
          return { state: 'refused', code: 'console-outdated', guidance: '管理台还不能只给全员可读的页，这一轮不给知识库。等本人在对话里说一句话再读。' }
        }
        return json({ state: 'done', do: reading, ...company ? { audience: 'company' } : {}, result: answer })
      } catch (error) {
        const code = error instanceof MuseConsoleError ? error.code : 'unavailable'
        const guidance = code === 'not-found' ? '没有这一页，或者这一轮读不了它。先用 search 找到页的 id。' : CONSOLE_FAILURES[code]
        return { state: 'failed', code, guidance }
      }
    },
  }))
}
