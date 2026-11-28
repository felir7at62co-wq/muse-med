/**
 * The deferred `drama_shell_upload` tool: create a drama in 剧壳 (the Jubian drama-shell library) and upload a finished
 * drama's files from a folder in the working directory, after the owner confirms once on a card.
 *
 * The card names the title, the episode count, the files by kind, the 剧壳 group (always the person's own) and the total
 * size. Only control calls go through the company gateway with the person's saved 剧壳 token; file bytes go from this
 * computer straight to the signed storage addresses 剧壳 returns. Files of at most 5 MiB are PUT once; larger ones in
 * 5 MiB parts, three at a time. A file 剧壳 already holds (same name and md5) is not sent again. The folder keeps a
 * record (`.剧壳上传.json`) of the drama id and the files done, so a run that stopped resumes without creating the drama
 * twice. Nothing is deleted, renamed or edited in 剧壳.
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, readdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import { MuseConnectorError, type MuseConnectorClient, type MuseConnectorFailure, type MuseShellFileFields } from './connectors.ts'

/** Tool name, also named to the approval service as one whose question is asked under every permission mode. */
export const SHELL_UPLOAD_TOOL = 'drama_shell_upload'
/** Largest file sent in one PUT; larger files go in parts of this size (剧壳's own front-end constant). */
const PART_BYTES = 5 * 1024 * 1024
const RECORD = '.剧壳上传.json'
const MAX_FILES = 2000
const RATE_WAIT_MS = 60_000
const RATE_TRIES = 5

/** Bounds and services of the upload tool. */
export interface MuseShellUploadOptions {
  /** Parts sent at once for one large file. */
  readonly partConcurrency: number
  /** Deadline of one PUT to storage. */
  readonly putTimeoutMs: number
  readonly fetcher?: typeof fetch
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

/** DS Bot's `museSpend` service: `ask` always puts the question on the owner's card and refuses where nobody can answer. */
type Answer = { go: true } | { go: false; reason: string }
interface OwnerAsk {
  ask(request: { exec: ToolRunContext; tool: string; reason: string; nothing: string }): Promise<Answer>
}

type Kind = 'final' | 'highlight_moment' | 'script' | 'subtitle' | 'poster' | 'lead'
const LABELS: Record<Kind, string> = { final: '成片', highlight_moment: '高光', script: '剧本', subtitle: '字幕', poster: '海报', lead: '主角' }
const ORDER: Kind[] = ['final', 'script', 'subtitle', 'poster', 'lead', 'highlight_moment']
const TYPES: Record<string, string> = {
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/x-m4v', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword', '.txt': 'text/plain', '.srt': 'application/x-subrip', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
}

interface Item {
  readonly rel: string
  readonly path: string
  readonly name: string
  readonly size: number
  readonly kind: Kind
  readonly episode: number | null
  readonly type: string
}
const uploadRecord = z.object({
  version: z.literal(1),
  dramaId: z.string().nullable(),
  title: z.string().nullable(),
  files: z.record(z.string(), z.object({ md5: z.string(), size: z.number(), fileId: z.union([z.string(), z.number()]).nullable() })),
})
type UploadRecord = z.infer<typeof uploadRecord>

const GUIDANCE: Partial<Record<MuseConnectorFailure, string>> = {
  'sign-in-required': '未登录 Muse 账号或登录已失效。请用户先在设置中登录 Muse。',
  'not-connected': '还没连接剧壳。请用户到 设置 → 连接器 → 剧壳 连接。',
  expired: '剧壳 token 已过期，已停止上传。请用户到 设置 → 连接器 → 剧壳 重新连接，之后再调一次会接着传。',
  'not-configured': '服务器上还没开剧壳连接器。请用户找管理员。',
  forbidden: '这部剧不是用户所在组的，不能往里传文件。不填 drama_id 会新建一部。',
  'rate-limited': '调用太频繁，稍后再调一次会接着传。',
}

/** The kind and episode of one file by its name, or null for a file this tool does not upload. */
export function classifyShellFile(name: string): { kind: Kind; episode: number | null } | null {
  const ext = extname(name).toLowerCase()
  const episode = (() => {
    const marked = /第\s*(\d{1,4})\s*集/u.exec(name) ?? /(?:^|[^\d])(\d{1,4})(?=[^\d]*\.[A-Za-z0-9]+$)/u.exec(name)
    return marked ? Number(marked[1]) || null : null
  })()
  if (['.mp4', '.mov', '.m4v'].includes(ext)) return { kind: /高光|精彩/u.test(name) ? 'highlight_moment' : 'final', episode }
  if (['.docx', '.doc', '.txt'].includes(ext)) return { kind: 'script', episode: /第\s*\d{1,4}\s*集/u.test(name) ? episode : null }
  if (ext === '.srt') return { kind: 'subtitle', episode }
  if (['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) return { kind: /主角|人物|lead/iu.test(name) ? 'lead' : 'poster', episode: null }
  return null
}

const within = (root: string, path: string): boolean => {
  const inside = relative(root, path)
  return inside === '' || (inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside))
}
const size = (bytes: number): string => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`

async function scan(folder: string): Promise<{ items: Item[]; ignored: string[] }> {
  const items: Item[] = [], ignored: string[] = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) { if (depth < 2) await walk(path, depth + 1); continue }
      if (!entry.isFile()) continue
      const found = classifyShellFile(entry.name)
      if (found === null) { ignored.push(relative(folder, path)); continue }
      if (items.length >= MAX_FILES) throw new MuseConnectorError('invalid-input', `文件夹里超过 ${MAX_FILES} 个文件`)
      items.push({ rel: relative(folder, path), path, name: entry.name, size: (await stat(path)).size, ...found, type: TYPES[extname(entry.name).toLowerCase()] ?? 'application/octet-stream' })
    }
  }
  await walk(folder, 0)
  items.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || (a.episode ?? 0) - (b.episode ?? 0) || a.rel.localeCompare(b.rel))
  return { items: items.filter(item => item.size > 0), ignored }
}

async function md5(path: string, signal: AbortSignal): Promise<string> {
  const hash = createHash('md5')
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

async function readRecord(folder: string): Promise<UploadRecord> {
  try {
    const parsed = uploadRecord.safeParse(JSON.parse(await readFile(join(folder, RECORD), 'utf8')))
    if (parsed.success) return parsed.data
  } catch (_error) {
    // No record yet, or an unreadable one: start a new one.
  }
  return { version: 1, dramaId: null, title: null, files: {} }
}

async function writeRecord(folder: string, record: UploadRecord): Promise<void> {
  const target = join(folder, RECORD), temporary = `${target}.${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`)
  await rename(temporary, target)
}

/**
 * Register the deferred `drama_shell_upload` tool.
 * @param ctx - Tool scope; `museSpend` and `approval` are read when a call needs the owner's yes.
 * @param client - Gateway connector calls with the signed-in Muse login.
 * @param options - Part concurrency, PUT deadline and test seams.
 */
export function mountMuseShellUploadTool(ctx: Context, client: Pick<MuseConnectorClient, 'shellMe' | 'shellCreate' | 'shellDrama' | 'shellFiles' | 'shellPresign'
  | 'shellRegister' | 'shellInstant' | 'shellMultipartInit' | 'shellMultipartComplete' | 'shellMultipartAbort'>, options: MuseShellUploadOptions): void {
  const fetcher = options.fetcher ?? fetch
  const sleep = options.sleep ?? (async (ms: number, signal: AbortSignal) => { await wait(ms, undefined, { signal }) })

  // One control call, waiting out the gateway's per-person rate limit; every other refusal is thrown as it is.
  async function paced<T>(signal: AbortSignal, call: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try { return await call() }
      catch (error) {
        if (!(error instanceof MuseConnectorError) || error.code !== 'rate-limited' || attempt >= RATE_TRIES) throw error
        await sleep(RATE_WAIT_MS, signal)
      }
    }
  }

  async function put(url: string, body: Uint8Array<ArrayBuffer>, headers: Record<string, string>,
    signal: AbortSignal): Promise<string | null> {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(options.putTimeoutMs)])
    const response = await fetcher(url, { method: 'PUT', body, headers, redirect: 'error', signal: deadline })
    await response.body?.cancel()
    if (!response.ok) throw new Error(`storage refused the upload (${response.status})`)
    return response.headers.get('etag')
  }

  async function send(dramaId: string, item: Item, fields: MuseShellFileFields, signal: AbortSignal): Promise<string | number | null> {
    if (item.size <= PART_BYTES) {
      const type = { file_name: item.name, resource_type: item.kind, content_type: item.type }
      const signed = await paced(signal, async () => await client.shellPresign(dramaId, type))
      if (!signed.demo && signed.upload_url !== null) await put(signed.upload_url, await readFile(item.path), signed.headers, signal)
      return (await paced(signal, async () => await client.shellRegister(dramaId, { ...fields, object_key: signed.object_key }))).id
    }
    const count = Math.ceil(item.size / PART_BYTES)
    const init = { file_name: item.name, resource_type: item.kind, content_type: item.type, part_count: count,
      ...fields.episode_no === undefined ? {} : { episode_no: fields.episode_no } }
    const started = await paced(signal, async () => await client.shellMultipartInit(dramaId, init))
    if (started.part_urls.length !== count) throw new Error('剧壳 gave a wrong number of part addresses')
    const parts: Array<{ part_number: number; etag: string }> = []
    const handle = await open(item.path, 'r')
    try {
      let next = 0
      const worker = async (): Promise<void> => {
        for (let index = next++; index < count; index = next++) {
          const length = Math.min(PART_BYTES, item.size - index * PART_BYTES), chunk = Buffer.alloc(length)
          await handle.read(chunk, 0, length, index * PART_BYTES)
          const etag = await put(started.part_urls[index] ?? '', chunk, {}, signal)
          if (etag === null) throw new Error('storage gave no ETag for a part')
          parts.push({ part_number: index + 1, etag })
        }
      }
      await Promise.all(Array.from({ length: Math.min(options.partConcurrency, count) }, worker))
    } catch (error) {
      try { await client.shellMultipartAbort(dramaId, { object_key: started.object_key, upload_id: started.upload_id }) }
      catch (_abort) { /* The original failure is what the person needs; 剧壳 drops an unfinished upload on its own. */ }
      throw error
    } finally { await handle.close() }
    parts.sort((a, b) => a.part_number - b.part_number)
    const finished = { ...fields, object_key: started.object_key, upload_id: started.upload_id, parts }
    return (await paced(signal, async () => await client.shellMultipartComplete(dramaId, finished))).id
  }

  async function ask(exec: ToolRunContext, reason: string): Promise<{ go: true } | { go: false; reason: string }> {
    const gate = ctx.get('museSpend') as OwnerAsk | undefined
    if (gate !== undefined) return await gate.ask({ exec, tool: SHELL_UPLOAD_TOOL, reason, nothing: '没有上传' })
    const approval = ctx.get('approval')
    const allowed = approval !== undefined && exec.agent !== undefined && await approval.request({
      agent: exec.agent, callId: exec.callId, toolName: SHELL_UPLOAD_TOOL, reason, signal: exec.signal }) === 'allowed-once'
    return allowed ? { go: true } : { go: false, reason: '没有得到确认，没有上传。' }
  }

  ctx.tools.register(defineTool({
    name: SHELL_UPLOAD_TOOL, deferLoading: true,
    description: '把工作区里一个文件夹里做好的剧上传到剧壳（剧变的剧壳资源管理系统，连接器「剧壳」）：新建一部剧（或往本组已有的一部里加文件），再按类型传文件。'
      + '成片 mp4/mov（集数从文件名里取，如「第3集.mp4」「03.mp4」）、剧本 docx/doc/txt、字幕 srt、海报 jpg/png/webp（文件名含「主角」的算主角图）、文件名含「高光」的视频算高光；别的文件不传。'
      + '上传前在卡片上请用户确认一次：剧名、集数、各类文件数、剧壳里的组（只能是用户自己的组）、总大小。dry_run 只列计划不问也不传。'
      + '文件直接从这台电脑传到剧壳的存储；已经在剧壳里的同名同内容文件不重传；中断后再调一次会接着传，不会重复建剧。不能删除或改剧壳里的任何东西。',
    parameters: {
      folder: { type: 'string', required: true, description: '工作区里的文件夹路径，里面放这部剧要传的文件（可以有一两层子文件夹）。' },
      title: { type: 'string', description: '剧名；不填就用文件夹名（续传时用第一次的剧名）。' },
      episodes: { type: 'integer', description: '全剧集数；不填就按成片的最大集数算。' },
      drama_type: { type: 'string', enum: ['live_comic', 'anime', 'digital_human'], description: '新建时的类型：live_comic 真人漫剧（默认），anime 动漫剧目，digital_human 数字真人。' },
      drama_id: { type: 'string', description: '往剧壳里本组已有的一部剧里加文件时填它的编号；不填就新建（续传时自动用上次建的那部）。' },
      dry_run: { type: 'boolean', description: 'true 只列出会传什么，不问也不传。' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: args.title ?? args.folder, kind: args.dry_run === true ? 'read' : 'execute' }),
    async execute(args, exec): Promise<JsonValue> {
      const signal = exec.signal
      try {
        const cwd = exec.agent?.session.header.cwd
        if (cwd === undefined) return { state: 'error', code: 'no-workspace', guidance: '需要在一个有工作目录的对话里上传。' }
        const root = await realpath(cwd)
        const named = isAbsolute(args.folder) ? resolve(args.folder) : resolve(root, args.folder)
        let folder: string
        try { folder = await realpath(named) } catch (_error) { return { state: 'error', code: 'invalid-input', guidance: `找不到文件夹 ${args.folder}。` } }
        if (!within(root, folder) || folder === root || !(await stat(folder)).isDirectory()) return { state: 'error', code: 'invalid-input', guidance: '只能上传当前工作区里的一个子文件夹。' }
        const { items, ignored } = await scan(folder)
        if (items.length === 0) return { state: 'error', code: 'invalid-input', guidance: '文件夹里没有能传的文件（成片、剧本、字幕、海报、主角图）。', ...ignored.length ? { ignored: ignored.slice(0, 20) } : {} }
        const record = await readRecord(folder)
        const title = (record.title ?? args.title?.trim() ?? basename(folder)).slice(0, 100)
        if (!title) return { state: 'error', code: 'invalid-input', guidance: '需要剧名。' }
        const finals = items.filter(item => item.kind === 'final')
        const episodes = args.episodes ?? Math.max(finals.length, ...finals.map(item => item.episode ?? 0), 1)
        if (!Number.isSafeInteger(episodes) || episodes < 1 || episodes > 5000) return { state: 'error', code: 'invalid-input', guidance: 'episodes 是 1 到 5000 的整数。' }
        const dramaId = args.drama_id?.trim() || record.dramaId
        if (dramaId !== null && !/^[A-Za-z0-9_-]{1,64}$/u.test(dramaId)) return { state: 'error', code: 'invalid-input', guidance: 'drama_id 格式不对。' }
        const me = await paced(signal, async () => await client.shellMe())
        if (dramaId) {
          const drama = await paced(signal, async () => await client.shellDrama(dramaId))
          if (!drama.can_manage) return { state: 'error', code: 'forbidden', guidance: GUIDANCE.forbidden ?? '' }
        }
        const pending = items.filter(item => record.files[item.rel]?.size !== item.size)
        const counts = ORDER.map(kind => [kind, pending.filter(item => item.kind === kind).length] as const)
          .filter(([, count]) => count > 0)
        const total = pending.reduce((sum, item) => sum + item.size, 0)
        const plan = {
          title, episodes, group: me.group ?? '你在剧壳里的组', drama: dramaId ? `已有的第 ${dramaId} 号剧` : '新建',
          files: Object.fromEntries(counts.map(([kind, count]) => [LABELS[kind], count])), totalBytes: total, total: size(total),
          alreadyDone: items.length - pending.length, ...ignored.length ? { notUploaded: ignored.slice(0, 20) } : {},
        }
        if (pending.length === 0) return { state: 'ok', drama: { id: dramaId ?? null, title }, uploaded: [], notes: ['这个文件夹的文件都已经传过了。'] }
        if (args.dry_run === true) return { state: 'plan', ...plan, notes: ['去掉 dry_run 再调一次，会弹卡片请用户确认后上传。'] }
        const reason = `上传到剧壳：《${title}》，${episodes} 集，${dramaId ? `加到第 ${dramaId} 号剧` : '新建一部剧'}，组：${plan.group}；`
          + `${counts.map(([kind, count]) => `${LABELS[kind]} ${count} 个`).join('、')}，共 ${plan.total}。不能删除，传上去的文件只能到剧壳里处理。`
        const answer = await ask(exec, reason)
        if (!answer.go) return { state: 'not-confirmed', reason: answer.reason }
        let id = dramaId
        if (!id) {
          const created = await paced(signal, async () => await client.shellCreate({ title, episode_count: episodes, drama_type: args.drama_type ?? 'live_comic', market: 'domestic' }))
          id = String(created.id)
          record.dramaId = id
          record.title = title
          await writeRecord(folder, record)
        } else if (record.dramaId === null) { record.dramaId = id; record.title = title; await writeRecord(folder, record) }
        const there = await paced(signal, async () => await client.shellFiles(id))
        const held = new Set(there.map(file => `${file.name}|${file.md5 ?? file.bytes ?? ''}`))
        const uploaded: Array<{ name: string; kind: string; episode?: number; bytes: number; instant?: true }> = []
        const failed: Array<{ name: string; reason: string }> = []
        let skipped = 0
        for (const item of pending) {
          signal.throwIfAborted()
          const hash = await md5(item.path, signal)
          if (held.has(`${item.name}|${hash}`) || held.has(`${item.name}|${item.size}`)) {
            record.files[item.rel] = { md5: hash, size: item.size, fileId: null }; await writeRecord(folder, record); skipped += 1; continue
          }
          const fields: MuseShellFileFields = { file_name: item.name, resource_type: item.kind, size: item.size, file_md5: hash,
            ...item.episode === null ? {} : { episode_no: item.episode } }
          try {
            const instant = await paced(signal, async () => await client.shellInstant(id, fields))
            const fileId = instant.hit ? instant.file?.id ?? null : await send(id, item, fields, signal)
            record.files[item.rel] = { md5: hash, size: item.size, fileId }
            await writeRecord(folder, record)
            uploaded.push({ name: item.rel, kind: LABELS[item.kind], ...item.episode === null ? {} : { episode: item.episode },
              bytes: item.size,
              ...instant.hit ? { instant: true as const } : {} })
          } catch (error) {
            if (error instanceof MuseConnectorError && ['expired', 'not-connected', 'sign-in-required', 'not-configured', 'forbidden'].includes(error.code)) {
              return { state: 'error', code: error.code, guidance: GUIDANCE[error.code] ?? '', drama: { id, title }, uploaded, failed }
            }
            signal.throwIfAborted()
            const reason = error instanceof MuseConnectorError ? error.reason ?? error.code
              : error instanceof Error ? error.message : String(error)
            failed.push({ name: item.rel, reason: reason.slice(0, 120) })
          }
        }
        return { state: failed.length ? 'partial' : 'ok', drama: { id, title, group: plan.group }, uploaded, ...skipped ? { alreadyInShell: skipped } : {}, failed,
          notes: [failed.length ? '有文件没传上，再调一次会只传没传上的。' : '整部剧已传到剧壳。', ...ignored.length ? [`${ignored.length} 个文件不是能传的类型，没有传。`] : []] }
      } catch (error) {
        if (signal.aborted) throw error
        if (error instanceof MuseConnectorError) return { state: 'error', code: error.code, guidance: GUIDANCE[error.code] ?? error.reason ?? '没有完成，稍后再试。' }
        return { state: 'error', code: 'unavailable', guidance: '读文件或上传时出错，稍后再调一次会接着传。' }
      }
    },
  }))

  ctx.inject(['approval'], (scope) => {
    const approval = scope.get('approval')
    if (approval === undefined) return
    scope.effect(() => approval.allowMoneyAsks(SHELL_UPLOAD_TOOL), `muse-account: ${SHELL_UPLOAD_TOOL} asks under every policy`)
  })
}
