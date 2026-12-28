/** Derive short Bot-facing counts from one development gateway receipt. Never copy titles, links or free text. */
import { z } from 'zod'

const state = {
  queued: '排队中', running: '下载中', done: '原任务已完成', partial: '任务未全部完成',
  refused: '来源拒绝，已停止', failed: '任务失败', stopped: '任务已停止', interrupted: '任务已中断',
}
const count = z.int().nonnegative()
const episode = z.object({ episode: z.int().positive(), preview_suspected: z.boolean().optional() })
const receipt = z.object({
  ok: z.literal(true), job_id: z.string().min(1),
  state: z.enum(['queued', 'running', 'done', 'partial', 'refused', 'failed', 'stopped', 'interrupted']),
  series: z.object({
    id: z.string().min(1), episode_count: z.int().positive().max(10000).nullable(), accessible_episode_count: count.nullable(),
  }),
  preview_notice: z.string().nullish(),
})
const job = receipt.extend({
  requested: z.int().positive().nullable(), done: count, episodes: z.array(episode),
  reused: count, fetched: count, code: z.string().optional(),
  failed: z.array(z.object({ code: z.string().optional() })),
})
const links = receipt.extend({ items: z.array(episode.extend({ url: z.string().min(1) })) })
const page = z.object({ ok: z.literal(true), items: z.array(z.unknown()) })
const target = z.object({
  job_id: z.string().optional(), series_id: z.string().optional(), episodes: z.array(z.int().positive()).min(1).optional(),
})
const uncertain = '红果下载回执不完整或不一致，集数待核。请核对原任务，勿重新提交。'

/** Show short selections explicitly. A gap between stored episodes never implies a complete range. */
function selection(numbers: Set<number>): string {
  if (numbers.size === 0) return ''
  const sorted = [...numbers].sort((a, b) => a - b)
  const first = sorted[0]
  const last = sorted.at(-1)
  if (first !== undefined && last !== undefined && numbers.size > 1 && last - first === numbers.size - 1) {
    return `（第 ${first}–${last} 集）`
  }
  return numbers.size <= 5 ? `（第 ${sorted.join('、')} 集）` : ''
}

/** Only the current files count. Earlier fetches can expire, and other jobs can make more episodes available. */
function summarize(row: z.infer<typeof job> | z.infer<typeof links>, selected?: number[]): string {
  // A failed title match can include the catalog of a different drama. Link replies omit the failure code.
  if ('code' in row && row.code === 'title_not_exact') {
    return '开发站红果（任务失败）官网剧名与所填剧名不一致，不能引用这份目录的集数。请核对剧号或剧集页链接，勿重新提交。'
  }
  if ('items' in row && row.state === 'failed' && !row.items.length) {
    return '开发站红果（任务失败）本次未返回分集链接。请查原任务的失败原因，勿据此判断开放集数或重新提交。'
  }
  const total = row.series.episode_count
  const open = row.series.accessible_episode_count
  const files = 'items' in row ? row.items : row.episodes
  const numbers = new Set(files.map(item => item.episode))
  if (numbers.size !== files.length || (total !== null
    && ((open !== null && open > total) || files.some(item => item.episode > total)))) return uncertain
  if (selected) {
    const wanted = new Set(selected)
    if (wanted.size !== selected.length || files.some(item => !wanted.has(item.episode))
      || ('requested' in row && row.requested !== wanted.size)) return uncertain
  }

  const preview = row.preview_notice || files.some(item => item.preview_suspected)
  const facts = [
    total === null ? '总集数待核' : `全剧 ${total} 集`,
    open === null || ('code' in row && row.code === 'invalid_catalog') ? '开放集数待核' : `平台标注开放 ${open} 集`,
  ]
  if ('items' in row) {
    facts.push(`本次返回 ${files.length} 个分集链接${selection(numbers)}`)
  } else {
    const { requested, done, code } = row
    if (done !== files.length || (requested !== null && (done > requested || (total !== null && requested > total)))) return uncertain
    facts.push(requested === null ? '请求集数待核' : `本次请求 ${requested} 集`, `服务器现存 ${done} 集${selection(numbers)}`)
    if (row.reused > 0) facts.push(`任务记录复用 ${row.reused} 集、新取 ${row.fetched} 集`)
    if (code === 'public_preview_only') facts.push('未向官网请求尚未开放的视频')
    if (code === 'daily_limit') facts.push('已达当日下载上限')
    if (code === 'shorter_than_stated' || row.failed.some(item => item.code === 'shorter_than_stated')) {
      facts.push('时长不足的集未交付，请说明具体集号和原因')
    }
    if (row.state === 'done' && requested !== null) {
      if (done < requested) facts.push('原任务结束后文件已不齐')
      else if (total !== null && requested < total) facts.push('仅本次选集完成')
    }
  }
  if (preview) facts.push('部分文件可能只是片段，请保留预览提示')
  return `开发站红果（${state[row.state]}）${facts.join('，')}。本机实收需另核。`
}

/**
 * Interpret a successful native MCP result alongside its original data without starting or resuming a job.
 * @param name - Original tool name from the live development connection.
 * @param args - Arguments for this invocation, used to match the intended job or series.
 * @param value - Structured gateway response.
 * @returns A summary, or no addition for other tools and unsuccessful responses.
 */
export function downloadSummary(name: string, args: unknown, value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || !('ok' in value) || value.ok !== true) return undefined
  if (name === 'dl_jobs') {
    const list = page.safeParse(value)
    if (!list.success) return uncertain
    if (list.data.items.length === 0) return '本页没有红果下载任务，无法据此判断开放集数。'
    if (list.data.items.length > 1) return '本页有多条红果下载任务。请按剧号和任务号分别核对，勿累加重复集。'
    const single = job.safeParse(list.data.items[0])
    return single.success ? summarize(single.data) : uncertain
  }
  if (!['dl_start', 'dl_job', 'dl_stop', 'dl_links'].includes(name)) return undefined
  const request = target.safeParse(args)
  const parsed = (name === 'dl_links' ? links : job).safeParse(value)
  if (!request.success || !parsed.success) return uncertain
  const row = parsed.data
  if (name !== 'dl_start' && request.data.job_id !== row.job_id) return uncertain
  if (request.data.series_id !== undefined && request.data.series_id !== row.series.id) return uncertain
  return summarize(row, request.data.episodes)
}
