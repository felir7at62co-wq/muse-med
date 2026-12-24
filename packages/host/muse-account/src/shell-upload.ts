/**
 * The deferred `drama_shell_upload` tool: create a drama in 剧壳 (the Jubian drama-shell library) and upload a finished
 * drama's files from a folder in the working directory, after the owner confirms the plan once.
 *
 * The confirmation names the drama as 剧壳 knows it (an existing drama's number, title and 所属组; for a new one the title, the
 * episode count and the 剧壳 account it is created under, whose group 剧壳 assigns) and the files to send by kind and episode,
 * with counts for any beyond the display limit. Only control calls go through the company gateway with the person's saved 剧壳 token.
 * File bytes go from this computer straight to the signed storage addresses 剧壳 returns. Files of at most 5 MiB are PUT once; larger ones
 * in 5 MiB parts, three at a time.
 *
 * The folder keeps a record (`.剧壳上传.json`) of its drama, of a create request 剧壳 has not answered, and of each file
 * sent with its md5 and drama. A drama is created only after that record is written and under a request id the gateway
 * never sends twice, so a stopped, timed-out or read-only run never makes a second drama: a create whose outcome is unknown
 * stops the tool until the person names the drama 剧壳 holds (`drama_id`) or asks for another (`new_drama`). A file counts
 * as sent only when 剧壳 lists the same name and md5 in that drama, or the record names its 剧壳 file id there with the
 * same md5. Nothing is deleted, renamed or edited in 剧壳.
 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, type Stats } from 'node:fs'
import { open, readdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import {
  MuseConnectorError, type MuseConnectorClient, type MuseConnectorFailure, type MuseShellCreated, type MuseShellDramaInfo,
  type MuseShellFile, type MuseShellFileFields,
} from './connectors.ts'
import { TOKEN_IN_CHAT } from './connector-token-tool.ts'

/** Tool name, also named to the approval service as one whose question is asked under every permission mode. */
export const SHELL_UPLOAD_TOOL = 'drama_shell_upload'
/** Largest file sent in one PUT; larger files go in parts of this size (剧壳's own front-end constant). */
const PART_BYTES = 5 * 1024 * 1024
const RECORD = '.剧壳上传.json'
const MAX_FILES = 2000
const RATE_WAIT_MS = 60_000
const RATE_TRIES = 5
// Files listed individually in the confirmation and plan. Additional files are counted.
const LISTED = 200
const SEARCH_PAGES = 3
const DRAMA_ID = /^[A-Za-z0-9_-]{1,64}$/u
const DRAMA_TYPES = ['live_comic', 'anime', 'digital_human'] as const
type DramaType = typeof DRAMA_TYPES[number]
const TYPE_LABELS: Record<DramaType, string> = { live_comic: '真人漫剧', anime: '动漫剧目', digital_human: '数字真人' }

/** Bounds and services of the upload tool. */
export interface MuseShellUploadOptions {
  /** Parts sent at once for one large file. */
  readonly partConcurrency: number
  /** Deadline of one PUT to storage. */
  readonly putTimeoutMs: number
  /** Whether `muse_connector_token` is offered, so a missing or expired token's guidance names it. */
  readonly tokenInChat?: boolean
  readonly fetcher?: typeof fetch
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

/** The gateway calls the upload tool makes. */
export type MuseShellUploadClient = Pick<MuseConnectorClient, 'shellMe' | 'shellCreate' | 'shellCreateStatus' | 'shellSearch' | 'shellDrama'
  | 'shellFiles' | 'shellPresign' | 'shellRegister' | 'shellInstant' | 'shellMultipartInit' | 'shellMultipartComplete' | 'shellMultipartAbort'>

/** The optional `museSpend` service asks the owner and refuses where nobody can answer. */
type Answer = { go: true } | { go: false; reason: string }
interface OwnerAsk {
  ask(request: { exec: ToolRunContext; tool: string; reason: string; nothing: string }): Promise<Answer>
}

/** 剧壳 file kinds this tool sends. */
export type ShellFileKind = 'final' | 'highlight_moment' | 'script' | 'subtitle' | 'poster' | 'lead'
/** What one file's path says: the 剧壳 kind and episode it is sent as, or why it is not sent. */
export type ShellFileClass =
  | { readonly kind: ShellFileKind; readonly episode: number | null }
  | { readonly kind: null; readonly reason: string }

const LABELS: Record<ShellFileKind, string> = { final: '成片', highlight_moment: '高光', script: '剧本', subtitle: '字幕', poster: '海报', lead: '主角' }
const ORDER: ShellFileKind[] = ['final', 'script', 'subtitle', 'poster', 'lead', 'highlight_moment']
const VIDEO = new Set(['.mp4', '.mov', '.m4v'])
const IMAGE = new Set(['.jpg', '.jpeg', '.png', '.webp'])
const TYPES: Record<string, string> = {
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/x-m4v', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword', '.txt': 'text/plain', '.srt': 'application/x-subrip', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
}

interface Item {
  readonly rel: string
  readonly path: string
  readonly name: string
  readonly size: number
  readonly kind: ShellFileKind
  readonly episode: number | null
  readonly type: string
}
interface Skipped { readonly name: string; readonly reason: string }
interface Print { readonly hash: string; readonly stats: Stats }
interface Planned { readonly item: Item; readonly print: Print | null }

const fileEntry = z.object({ dramaId: z.string(), md5: z.string().regex(/^[0-9a-f]{32}$/u), size: z.number().int().nonnegative(),
  fileId: z.union([z.string(), z.number()]).nullable() })
const createRequest = z.object({ requestId: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/u), title: z.string().min(1).max(100),
  episodes: z.number().int().min(1).max(5000), dramaType: z.enum(DRAMA_TYPES) })
const uploadRecord = z.object({ version: z.literal(2), dramaId: z.string().regex(DRAMA_ID).nullable(), create: createRequest.nullable(),
  files: z.record(z.string(), fileEntry) })
// The record the first version of this tool wrote: files were not bound to a drama, so they belong to its one drama id.
const firstRecord = z.object({ version: z.literal(1), dramaId: z.string().regex(DRAMA_ID).nullable(), title: z.string().nullable(),
  files: z.record(z.string(), z.object({ md5: z.string().regex(/^[0-9a-f]{32}$/u), size: z.number().int().nonnegative(),
    fileId: z.union([z.string(), z.number()]).nullable() })) })
type UploadRecord = z.infer<typeof uploadRecord>
type CreateRequest = z.infer<typeof createRequest>

/** One answer that ends the call without uploading: a code the model can act on and Chinese guidance. */
interface Refusal { readonly state: 'error'; readonly code: string; readonly guidance: string; readonly [key: string]: JsonValue }
const refusal = (code: string, guidance: string, extra: Record<string, JsonValue> = {}): Refusal => ({ state: 'error', code, guidance, ...extra })
const isRefusal = (value: object): value is Refusal => 'state' in value && value.state === 'error'

const NOT_CONNECTED = '还没连接剧壳。请用户到 网页管理台 → 连接器 → 剧壳 连接。'
const EXPIRED = '剧壳 token 已过期，已停止上传。请用户到 网页管理台 → 连接器 → 剧壳 重新连接，之后再调一次会接着传。'
const GUIDANCE: Partial<Record<MuseConnectorFailure, string>> = {
  'sign-in-required': '未登录 Muse 账号或登录已失效。请用户先在设置中登录 Muse。',
  'not-connected': NOT_CONNECTED,
  expired: EXPIRED,
  'not-configured': '服务器上还没开剧壳连接器。请用户找管理员。',
  forbidden: '这部剧不是用户所在组的，不能往里传文件。',
  'rate-limited': '调用太频繁，稍后再调一次会接着传。',
}
const READ_ONLY = '这个文件夹不能写，记不下上传进度；为了不重复建剧，没有建剧也没有上传。请把这部剧放到能写的文件夹里再传。'
const RECORD_UNREADABLE = `这个文件夹的上传记录（${RECORD}）读不出来；为了不重复建剧，没有继续。请用户看一下这个文件：剧壳里已经有这部剧时，填 drama_id 再调，会按剧壳里已有的文件接着传。`
const GATEWAY_OUTDATED = '服务器上的网关还是旧版本，不能保证不重复建剧，这次没有建剧。往剧壳里已有的剧里加文件（填 drama_id）可以照常用。'
const STOPPING: readonly MuseConnectorFailure[] = ['expired', 'not-connected', 'sign-in-required', 'not-configured', 'forbidden']
// Failures that come before 剧壳 acted on a write: nothing was created or registered.
const BEFORE_SHELL: readonly MuseConnectorFailure[] = ['invalid-input', 'not-connected', 'expired', 'not-configured', 'forbidden', 'rate-limited', 'sign-in-required', 'not-found']
const definite = (error: unknown): error is MuseConnectorError => error instanceof MuseConnectorError && BEFORE_SHELL.includes(error.code)

/** The local file changed after it was read for the plan, so what would be registered is not what was confirmed. */
class FileChanged extends Error {
  constructor() { super('文件在上传途中被改过，这次没有登记；再调一次会按新内容传') }
}
/** A write that 剧壳 may have carried out without an answer arriving. */
class NoAnswer extends Error {}

const CHINESE_DIGITS: Readonly<Record<string, number>> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
const CHINESE_UNITS: Readonly<Record<string, number>> = { 十: 10, 百: 100, 千: 1000 }
/** A run of Chinese numerals (十二, 二十, 一百零五); Arabic digits never reach it. */
function chineseNumber(text: string): number {
  let total = 0, digit = 0, seen = false
  for (const char of text) {
    const unit = CHINESE_UNITS[char]
    if (unit === undefined) {
      const value = CHINESE_DIGITS[char]
      if (value === undefined) return Number.NaN
      digit = value
    } else { total += (digit || 1) * unit; digit = 0 }
    seen = true
  }
  return seen ? total + digit : Number.NaN
}
const episodeNumber = (text: string): number | null => {
  const value = /^\d+$/u.test(text) ? Number(text) : chineseNumber(text)
  return value >= 1 && value <= 9999 ? value : null
}
// 「第3集」「第十二集」「EP03」「E03」「03集」: the episode named outright.
const MARKED = [
  /第\s*(\d{1,4}|[零〇一二两三四五六七八九十百千]{1,6})\s*[集话話]/u,
  // `i` already covers both cases, so the class names one range.
  /(?<![a-z])(?:episode|ep|e)\s*[._-]?\s*(\d{1,4})(?!\d)/iu,
  /(?<!\d)(\d{1,4})\s*[集话話]/u,
]
// A date a video name carries: 2026-11-28, 2026.11.28, 2026_11_28, 2026年11月28日, 20261128, or the year alone.
// Matched whole, because its parts would otherwise read as an episode. A 19xx or 20xx on either side of a resolution's x
// (1920 in 1080x1920, 2020 in 1080 x 2020) is half of that resolution, not a year, so it is left for NOT_EPISODE.
const DATE = new RegExp('(?<!\\d)(?<!\\d\\s*[xX×*]\\s*)(?:19|20)\\d{2}(?:\\s*[-._年]\\s*(?:0?[1-9]|1[0-2])'
  + '(?:\\s*[-._月]\\s*(?:0?[1-9]|[12]\\d|3[01])\\s*日?)?|(?:0[1-9]|1[0-2])(?:[01]\\d|3[01])|\\d{4})?(?!\\d)(?!\\s*[xX×*]\\s*\\d)', 'gu')
// Numbers a video name carries that are not its episode: resolution, version, codec and frame rate.
const NOT_EPISODE = new RegExp('(?<![A-Za-z0-9])(?:\\d{3,4}\\s*[pPiI]|[1-8]\\s*[kK]|\\d{3,4}\\s*[xX×*]\\s*\\d{3,4}'
  // A frame rate is written 60fps, 60 fps, 60帧, 60 帧 or 60帧/秒.
  + '|\\d{2,3}\\s*[-_.]?\\s*(?:fps|帧(?:[/／]秒)?)'
  + '|[vV]\\s*\\d{1,3}|[hHxX]\\.?26[45])' + '(?![A-Za-z0-9])', 'gu')

// An episode named outright; with `loose`, also the one number left once resolution, version and date are taken out.
// A name that names two different episodes (a file of two episodes joined) names none.
function episodeOf(stem: string, loose: boolean): number | null {
  // The date goes first: a year written straight after a resolution or a frame rate (1080p2026, 60帧2026) would otherwise
  // keep NOT_EPISODE from seeing where that ends.
  const dated = stem.replace(DATE, ' ').replace(NOT_EPISODE, ' ')
  for (const pattern of MARKED) {
    const named = new Set([...stem.matchAll(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`))]
      .map(match => episodeNumber(match[1] ?? '')).filter(episode => episode !== null))
    if (named.size > 1) return null
    if (named.size === 1) return [...named][0] ?? null
  }
  if (!loose) return null
  const numbers = dated.match(/\d+/gu) ?? []
  const only = numbers.length === 1 ? numbers[0] : undefined
  return only === undefined ? null : episodeNumber(only)
}

/**
 * The 剧壳 kind and episode of one file by its path in the drama folder. Folder names count as kind words (a picture in
 * 「海报/」 is a poster), the file name alone gives the episode. A finished episode whose number the name does not give,
 * a text file that does not say 剧本 or 字幕, a picture that does not say 海报 or 主角, and any other type are not sent.
 * @param path - Path relative to the drama folder.
 * @returns The kind and episode to send it as, or why it is not sent.
 */
export function classifyShellFile(path: string): ShellFileClass {
  const name = basename(path), ext = extname(name).toLowerCase(), stem = name.slice(0, name.length - ext.length)
  const words = path.slice(0, path.length - ext.length)
  if (VIDEO.has(ext)) {
    const episode = episodeOf(stem, true)
    if (/高光|精彩/u.test(words)) return { kind: 'highlight_moment', episode }
    return episode === null ? { kind: null, reason: '成片没认出集数（文件名里写上「第N集」）' } : { kind: 'final', episode }
  }
  if (ext === '.srt') return { kind: 'subtitle', episode: episodeOf(stem, true) }
  if (ext === '.docx' || ext === '.doc') return { kind: 'script', episode: episodeOf(stem, false) }
  if (ext === '.txt') {
    if (/字幕|subtitle/iu.test(words)) return { kind: 'subtitle', episode: episodeOf(stem, true) }
    if (/剧本|脚本|script|简介|大纲|梗概|分集/iu.test(words)) return { kind: 'script', episode: episodeOf(stem, false) }
    return { kind: null, reason: '认不出这个 txt 是剧本还是字幕（文件名里写上「剧本」或「字幕」）' }
  }
  if (IMAGE.has(ext)) {
    if (/主角|人物|角色|lead/iu.test(words)) return { kind: 'lead', episode: null }
    if (/海报|封面|poster|cover/iu.test(words)) return { kind: 'poster', episode: null }
    return { kind: null, reason: '认不出这张图是海报还是主角图（文件名里写上「海报」或「主角」）' }
  }
  return { kind: null, reason: '不是能传的类型' }
}

const within = (root: string, path: string): boolean => {
  const inside = relative(root, path)
  return inside === '' || (inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside))
}
const size = (bytes: number): string => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
const normal = (title: string): string => title.normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase()
const writable = (drama: MuseShellDramaInfo): boolean => drama.writable ?? drama.can_manage
const group = (drama: MuseShellDramaInfo): string => drama.group ?? '剧壳没写'

/**
 * A file name as the confirmation and the notes spell it. The list bullet, the reason's parentheses and the separator between
 * names are backslashed where the name itself holds one, and a control character (a line feed would start a line of its
 * own, an escape sequence could rewrite the terminal) becomes `\xNN`. The name stays recognisable; the structured
 * `notUploaded` entries carry it unchanged.
 * @param name - A path relative to the drama folder.
 * @returns The name, safe inside one line of Chinese prose.
 */
function shownName(name: string): string {
  let out = ''
  for (const character of name) {
    const code = character.codePointAt(0) ?? 0
    if ('\\（）「」、·'.includes(character)) out += `\\${character}`
    else if (code < 0x20 || code === 0x7f) out += `\\x${code.toString(16).padStart(2, '0')}`
    else out += character
  }
  return out
}

async function scan(folder: string): Promise<{ items: Item[]; skipped: Skipped[] }> {
  const items: Item[] = [], skipped: Skipped[] = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) { if (depth < 2) await walk(path, depth + 1); continue }
      if (!entry.isFile()) continue
      if (items.length + skipped.length >= MAX_FILES) throw new MuseConnectorError('invalid-input', `文件夹里超过 ${MAX_FILES} 个文件`)
      const rel = relative(folder, path), found = classifyShellFile(rel), bytes = (await stat(path)).size
      if (found.kind === null) { skipped.push({ name: rel, reason: found.reason }); continue }
      if (bytes === 0) { skipped.push({ name: rel, reason: '是空文件' }); continue }
      items.push({ rel, path, name: entry.name, size: bytes, kind: found.kind, episode: found.episode, type: TYPES[extname(entry.name).toLowerCase()] ?? 'application/octet-stream' })
    }
  }
  await walk(folder, 0)
  items.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || (a.episode ?? 0) - (b.episode ?? 0) || a.rel.localeCompare(b.rel))
  return { items, skipped }
}

async function fingerprint(path: string, signal: AbortSignal): Promise<Print> {
  const stats = await stat(path), hash = createHash('md5')
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk as Buffer)
  return { hash: hash.digest('hex'), stats }
}
const unchanged = (before: Stats, after: Stats): boolean =>
  before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs && before.ino === after.ino

const emptyRecord = (): UploadRecord => ({ version: 2, dramaId: null, create: null, files: {} })

/** Files not sent, as the tool result lists them: the first 50 with the reason each one stays behind, and how many the list
 * leaves out when the folder holds more. A truncated list that does not say so reads as the whole of it.
 * @param skipped - Every file the scan refused.
 * @returns The `notUploaded` pair of fields, or nothing when every file is sent.
 */
const notUploadedField = (skipped: Skipped[]): Record<string, JsonValue> => skipped.length === 0 ? {}
  : { notUploaded: skipped.slice(0, 50).map(file => ({ name: file.name, reason: file.reason })),
    ...skipped.length > 50 ? { notUploadedNotListed: skipped.length - 50 } : {} }

// The folder's record: a new one when the file is missing, 'unreadable' when it exists but cannot be trusted.
async function readRecord(folder: string): Promise<UploadRecord | 'unreadable'> {
  let text: string
  try { text = await readFile(join(folder, RECORD), 'utf8') }
  catch (error) { return error instanceof Error && 'code' in error && error.code === 'ENOENT' ? emptyRecord() : 'unreadable' }
  let value: unknown
  try { value = JSON.parse(text) }
  catch (_error) { return 'unreadable' }
  const current = uploadRecord.safeParse(value)
  if (current.success) return current.data
  const first = firstRecord.safeParse(value)
  if (!first.success) return 'unreadable'
  const { dramaId } = first.data
  return { version: 2, dramaId, create: null,
    files: dramaId === null ? {} : Object.fromEntries(Object.entries(first.data.files).map(([rel, file]) => [rel, { dramaId, ...file }])) }
}

async function writeRecord(folder: string, record: UploadRecord): Promise<void> {
  const target = join(folder, RECORD), temporary = `${target}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`)
  await rename(temporary, target)
}

// Whether a file can be written in the folder, by writing and removing an empty one.
async function canWrite(folder: string): Promise<boolean> {
  const probe = join(folder, `${RECORD}.${randomUUID()}.probe`)
  try { await writeFile(probe, '') }
  catch (_error) { return false }
  try { await unlink(probe) }
  catch (_error) { /* An empty dot file left behind changes nothing; the folder took a write, which is what was asked. */ }
  return true
}

interface Plan { readonly send: Planned[]; readonly held: Planned[]; readonly warnings: string[] }
/** A drama 剧壳 holds under the title a create wanted. */
interface NameDrama { readonly id: string; readonly title: string; readonly group: string | null; readonly episodes: number | null }
type Target =
  | { readonly kind: 'new'; readonly title: string; readonly episodes: number; readonly dramaType: DramaType; readonly requestId: string; readonly notes: string[] }
  | { readonly kind: 'existing'; readonly id: string; readonly drama: MuseShellDramaInfo; readonly files: MuseShellFile[]; readonly notes: string[]; readonly rebind: boolean }

/**
 * Register the deferred `drama_shell_upload` tool.
 * @param ctx - Tool scope; `museSpend` and `approval` are read when a call needs the owner's yes.
 * @param client - Gateway connector calls with the signed-in Muse login.
 * @param options - Part concurrency, PUT deadline and test seams.
 */
export function mountMuseShellUploadTool(ctx: Context, client: MuseShellUploadClient, options: MuseShellUploadOptions): void {
  const fetcher = options.fetcher ?? fetch
  const sleep = options.sleep ?? (async (ms: number, signal: AbortSignal) => { await wait(ms, undefined, { signal }) })
  // With muse_connector_token registered, a missing or expired token's guidance also offers the conversation.
  const guidance: Partial<Record<MuseConnectorFailure, string>> = options.tokenInChat === true
    ? { ...GUIDANCE, 'not-connected': `${NOT_CONNECTED}${TOKEN_IN_CHAT}`, expired: `${EXPIRED}${TOKEN_IN_CHAT}` } : GUIDANCE
  // Folders with a call running: a second call for one folder could ask for and create a second drama.
  const busy = new Set<string>()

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

  // A write whose failure may have happened after 剧壳 acted is reported as NoAnswer; one refused before stays as it is.
  async function answered<T>(signal: AbortSignal, call: () => Promise<T>): Promise<T> {
    try { return await paced(signal, call) }
    catch (error) {
      if (definite(error)) throw error
      throw new NoAnswer(error instanceof MuseConnectorError ? error.reason ?? `没有收到剧壳的回答（${error.code}）` : '没有收到剧壳的回答')
    }
  }

  async function put(url: string, body: Uint8Array<ArrayBuffer>, headers: Record<string, string>,
    signal: AbortSignal): Promise<string | null> {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(options.putTimeoutMs)])
    const response = await fetcher(url, { method: 'PUT', body, headers, redirect: 'error', signal: deadline })
    await response.body?.cancel()
    if (!response.ok) throw new Error(`存储拒绝了这次上传（${response.status}）`)
    return response.headers.get('etag')
  }

  async function send(dramaId: string, item: Item, fields: MuseShellFileFields, print: Print,
    signal: AbortSignal): Promise<string | number | null> {
    if (item.size <= PART_BYTES) {
      const bytes = await readFile(item.path)
      if (bytes.byteLength !== item.size || createHash('md5').update(bytes).digest('hex') !== print.hash) throw new FileChanged()
      const type = { file_name: item.name, resource_type: item.kind, content_type: item.type }
      const signed = await paced(signal, async () => await client.shellPresign(dramaId, type))
      if (!signed.demo && signed.upload_url !== null) await put(signed.upload_url, bytes, signed.headers, signal)
      return (await answered(signal, async () => await client.shellRegister(dramaId, { ...fields, object_key: signed.object_key }))).id
    }
    const count = Math.ceil(item.size / PART_BYTES)
    const init = { file_name: item.name, resource_type: item.kind, content_type: item.type, part_count: count,
      ...fields.episode_no === undefined ? {} : { episode_no: fields.episode_no } }
    const started = await paced(signal, async () => await client.shellMultipartInit(dramaId, init))
    const upload = { object_key: started.object_key, upload_id: started.upload_id }
    const abort = async (): Promise<void> => {
      try { await client.shellMultipartAbort(dramaId, upload) }
      catch (_abort) { /* The failure that led here is what the person needs; an unfinished upload holds no file in the drama. */ }
    }
    const parts: Array<{ part_number: number; etag: string }> = []
    try {
      if (started.part_urls.length !== count) throw new Error('剧壳给的分片地址数不对')
      const handle = await open(item.path, 'r')
      try {
        let next = 0, stopped = false
        const worker = async (): Promise<void> => {
          for (let index = next++; index < count && !stopped; index = next++) {
            const length = Math.min(PART_BYTES, item.size - index * PART_BYTES), chunk = Buffer.alloc(length)
            const { bytesRead } = await handle.read(chunk, 0, length, index * PART_BYTES)
            if (bytesRead !== length) throw new FileChanged()
            const etag = await put(started.part_urls[index] ?? '', chunk, {}, signal)
            if (etag === null) throw new Error('存储没有给分片的 ETag')
            parts.push({ part_number: index + 1, etag })
          }
        }
        // After one part fails no other part starts, and every part already on its way is waited for before the abort.
        const settled = await Promise.allSettled(Array.from({ length: Math.min(options.partConcurrency, count) },
          async () => { try { await worker() } catch (error) { stopped = true; throw error } }))
        const failure = settled.find(result => result.status === 'rejected')
        if (failure !== undefined) throw failure.reason
      } finally { await handle.close() }
      if (!unchanged(print.stats, await stat(item.path))) throw new FileChanged()
    } catch (error) {
      await abort()
      throw error
    }
    parts.sort((a, b) => a.part_number - b.part_number)
    const finished = { ...fields, ...upload, parts }
    try { return (await answered(signal, async () => await client.shellMultipartComplete(dramaId, finished))).id }
    catch (error) {
      // 剧壳 refused before completing, so the parts are dropped; after no answer the upload may be complete and stays.
      if (!(error instanceof NoAnswer)) await abort()
      throw error
    }
  }

  async function ask(exec: ToolRunContext, reason: string): Promise<{ go: true } | { go: false; reason: string }> {
    const gate = ctx.get('museSpend') as OwnerAsk | undefined
    if (gate !== undefined) return await gate.ask({ exec, tool: SHELL_UPLOAD_TOOL, reason, nothing: '没有上传' })
    const approval = ctx.get('approval')
    // The native approval applies to this upload only, under every permission mode.
    const allowed = approval !== undefined && exec.agent !== undefined && await approval.requestMoney({
      agent: exec.agent, callId: exec.callId, toolName: SHELL_UPLOAD_TOOL, reason, signal: exec.signal }) === 'allowed-once'
    return allowed ? { go: true } : { go: false, reason: '没有得到确认，没有上传。' }
  }

  // A drama by id, or null when 剧壳 has none.
  async function dramaOf(id: string, signal: AbortSignal): Promise<MuseShellDramaInfo | null> {
    try { return await paced(signal, async () => await client.shellDrama(id)) }
    catch (error) { if (error instanceof MuseConnectorError && error.code === 'not-found') return null; throw error }
  }

  // What became of a create request; a gateway that cannot say is treated as not knowing.
  async function createState(request: CreateRequest, signal: AbortSignal): Promise<{ state: 'none' | 'uncertain' | 'created'; dramaId: string | null }> {
    try {
      const state = await paced(signal, async () => await client.shellCreateStatus(request.requestId))
      return state.state === 'created' && state.drama_id === null ? { state: 'uncertain', dramaId: null } : { state: state.state, dramaId: state.drama_id }
    } catch (error) {
      if (error instanceof MuseConnectorError && error.code === 'not-found') return { state: 'uncertain', dramaId: null }
      throw error
    }
  }

  // Dramas 剧壳 holds under this exact title, from the first pages of its search.
  async function namesakes(title: string, signal: AbortSignal): Promise<NameDrama[]> {
    const key = normal(title), found: NameDrama[] = []
    for (let page = 1; page <= SEARCH_PAGES; page += 1) {
      const result = await paced(signal, async () => await client.shellSearch(title, page))
      for (const item of result.items) {
        if (normal(item.name) !== key) continue
        found.push({ id: String(item.id), title: item.name, group: item.group ?? null, episodes: item.episodes ?? null })
      }
      if (!result.has_more) break
    }
    return found
  }
  const listed = (dramas: Array<{ id: string; group: string | null }>): string =>
    dramas.length === 0 ? '剧壳里按剧名没有搜到同名的剧' : `剧壳里同名的剧：${dramas.map(drama => `第 ${drama.id} 号（所属组：${drama.group ?? '剧壳没写'}）`).join('、')}`

  interface Args {
    readonly title?: string | undefined
    readonly episodes?: number | undefined
    readonly drama_type?: string | undefined
    readonly drama_id?: string | undefined
    readonly new_drama?: boolean | undefined
    readonly dry_run?: boolean | undefined
  }

  async function newTarget(args: Args, folder: string, items: Item[], notes: string[], signal: AbortSignal): Promise<Target | Refusal> {
    const title = (args.title?.trim() || basename(folder)).slice(0, 100)
    if (!title) return refusal('invalid-input', '需要剧名。')
    const finals = items.filter(item => item.kind === 'final')
    const episodes = args.episodes ?? Math.max(0, ...finals.map(item => item.episode ?? 0))
    if (!Number.isSafeInteger(episodes) || episodes < 1 || episodes > 5000) return refusal('invalid-input', finals.length ? 'episodes 是 1 到 5000 的整数。' : '没有成片可以数集数：新建时要写明 episodes（1 到 5000）。')
    const dramaType = DRAMA_TYPES.find(type => type === args.drama_type) ?? 'live_comic'
    const requestId = randomUUID()
    // Only a gateway that keeps create requests may create: with an older one a retry could make a second drama.
    try { await paced(signal, async () => await client.shellCreateStatus(requestId)) }
    catch (error) { if (error instanceof MuseConnectorError && error.code === 'not-found') return refusal('gateway-outdated', GATEWAY_OUTDATED); throw error }
    return { kind: 'new', title, episodes, dramaType, requestId, notes }
  }

  async function existingTarget(id: string, record: UploadRecord, notes: string[], rebind: boolean, signal: AbortSignal,
    gone: (id: string) => Refusal, closed: (drama: MuseShellDramaInfo) => Refusal): Promise<Target | Refusal> {
    const drama = await dramaOf(id, signal)
    if (drama === null) return gone(id)
    if (!writable(drama)) return closed(drama)
    return { kind: 'existing', id, drama, files: await paced(signal, async () => await client.shellFiles(id)), notes, rebind: rebind || record.create !== null }
  }

  // Which drama this call fills: the one named, a new one, the record's, or one its unanswered create request made.
  async function targetOf(args: Args, record: UploadRecord, folder: string, items: Item[], signal: AbortSignal): Promise<Target | Refusal> {
    const wanted = args.drama_id?.trim() || undefined
    const recordGone = (id: string) => refusal('record-drama-gone', `上传记录（${RECORD}）里的第 ${id} 号剧在剧壳里找不到了。要传到本组别的剧，填 drama_id；要新建一部，加 new_drama: true，建剧前会请用户确认。`)
    const recordClosed = (drama: MuseShellDramaInfo) => refusal('record-drama-forbidden', `上传记录（${RECORD}）里的第 ${String(drama.id)} 号剧《${drama.title}》（所属组：${group(drama)}），你现在不能往里传了。要传到本组别的剧，填 drama_id；要新建一部，加 new_drama: true，建剧前会请用户确认。`)
    if (wanted !== undefined) {
      const notes = record.dramaId !== null && record.dramaId !== wanted ? [`这个文件夹之前传到第 ${record.dramaId} 号剧，这次改传到第 ${wanted} 号。`] : []
      return await existingTarget(wanted, record, notes, record.dramaId !== wanted, signal,
        id => refusal('not-found', `剧壳里没有第 ${id} 号剧。`),
        drama => refusal('forbidden', `第 ${String(drama.id)} 号剧《${drama.title}》的所属组是 ${group(drama)}，不是你所在的组，不能往里传。`
          + (record.dramaId === null ? '不填 drama_id 会新建一部。' : record.dramaId === wanted ? '' : `不填 drama_id 会接着传到上传记录里的第 ${record.dramaId} 号剧。`)))
    }
    const pending = record.create === null ? undefined : { request: record.create, ...await createState(record.create, signal) }
    if (args.new_drama === true) {
      const notes: string[] = []
      if (record.dramaId !== null) notes.push(`这个文件夹之前传到第 ${record.dramaId} 号剧，这次另建一部。`)
      if (pending?.state === 'created') notes.push(`上次建的《${pending.request.title}》已经建好了（第 ${pending.dramaId ?? ''} 号），这次另建一部。`)
      if (pending?.state === 'uncertain') notes.push(`上次建《${pending.request.title}》没有收到剧壳的结果；${listed(await namesakes(pending.request.title, signal))}。这次另建一部。`)
      return await newTarget(args, folder, items, notes, signal)
    }
    if (pending?.state === 'created' && pending.dramaId !== null)
      return await existingTarget(pending.dramaId, record, [`上次建的第 ${pending.dramaId} 号剧已经建好了，这次接着往里传。`], true, signal, recordGone, recordClosed)
    if (pending?.state === 'uncertain') {
      const found = await namesakes(pending.request.title, signal)
      return refusal('create-uncertain', `上次建剧《${pending.request.title}》没有收到剧壳的结果，剧壳里可能已经有这部剧了，所以没有再建。${listed(found)}。`
        + '请用户到剧壳里看一下：是上次建的，就用 drama_id 填它的编号再调（会接着往里传）；确实没有建成，再调时加 new_drama: true，建剧前会请用户确认。',
      { candidates: found.map(drama => ({ id: drama.id, title: drama.title, group: drama.group, episodes: drama.episodes })) })
    }
    if (record.dramaId !== null)
      return await existingTarget(record.dramaId, record, [], pending !== undefined, signal, recordGone, recordClosed)
    return await newTarget(args, folder, items, pending === undefined ? [] : [`上次建《${pending.request.title}》的请求没有发到剧壳，这次重新建。`], signal)
  }

  // What is sent and what 剧壳 already holds; a file is hashed only when something there could match it.
  // What is sent and what 剧壳 already holds; a file is hashed only when something there could match it. The warnings list
  // what the person should see before saying yes: a name 剧壳 holds with other bytes, episodes repeated or missing.
  async function planFiles(target: Target, record: UploadRecord, items: Item[],
    signal: AbortSignal): Promise<Plan> {
    const send: Planned[] = [], held: Planned[] = [], warnings: string[] = []
    if (target.kind === 'new') send.push(...items.map(item => ({ item, print: null })))
    else {
      const byName = new Map<string, MuseShellFile[]>()
      for (const file of target.files) byName.set(file.name, [...byName.get(file.name) ?? [], file])
      for (const item of items) {
        const entry = record.files[item.rel], recorded = entry !== undefined && entry.dramaId === target.id ? entry : undefined
        const there = byName.get(item.name) ?? []
        const print = recorded !== undefined || there.length > 0 ? await fingerprint(item.path, signal) : null
        // 剧壳 must list this content, or the file the record names with the same bytes; bytes alone are not enough.
        const kept = print !== null && (there.some(file => file.md5 === print.hash)
          || recorded !== undefined && recorded.md5 === print.hash && recorded.fileId !== null
            && there.some(file => String(file.id) === String(recorded.fileId)))
        if (!kept && there.length > 0) {
          warnings.push(there.every(file => file.md5 === null) ? `剧壳里已经有同名的 ${shownName(item.name)}，剧壳没给 md5、比不了内容，会再传一份。`
            : `剧壳里的 ${shownName(item.name)} 跟这边的内容不一样，会再传一份新的（旧的要到剧壳里处理）。`)
        }
        if (kept) held.push({ item, print })
        else send.push({ item, print })
      }
    }
    const episodes = target.kind === 'new' ? target.episodes : target.drama.episodes
    const shellFinals = target.kind === 'new' ? [] : target.files.filter(file => file.resource_type === 'final' && file.episode !== null)
    const byEpisode = new Map<number, string[]>()
    for (const { item } of [...send, ...held]) if (item.kind === 'final' && item.episode !== null) byEpisode.set(item.episode, [...byEpisode.get(item.episode) ?? [], shownName(item.rel)])
    for (const [episode, names] of [...byEpisode].sort(([a], [b]) => a - b)) {
      if (names.length > 1) warnings.push(`第 ${episode} 集有 ${names.length} 个成片：${names.join('、')}。`)
      if (episodes !== null && episode > episodes) warnings.push(`${names.join('、')} 是第 ${episode} 集，超过了全剧的 ${episodes} 集。`)
    }
    // A file already sent to this drama is not listed again; 剧壳 needs no second copy of one episode.
    const sentNames = new Set(Object.entries(record.files).filter(([, entry]) => entry.dramaId === (target.kind === 'new' ? '' : target.id)).map(([rel]) => rel))
    for (const { item } of send) {
      const there = item.kind === 'final' && !sentNames.has(item.rel) ? shellFinals.filter(file => file.episode === item.episode) : []
      if (there.length > 0) warnings.push(`第 ${item.episode ?? ''} 集在剧壳里已经有成片（${there.map(file => shownName(file.name)).join('、')}），${shownName(item.rel)} 会再传一个。`)
    }
    const present = new Set([...byEpisode.keys(), ...shellFinals.map(file => file.episode)])
    if (episodes !== null && byEpisode.size > 0) {
      const missing = Array.from({ length: Math.min(episodes, 5000) }, (_, index) => index + 1).filter(episode => !present.has(episode))
      if (missing.length > 0) warnings.push(`没有第 ${missing.slice(0, 20).join('、')}${missing.length > 20 ? ` 等 ${missing.length}` : ''} 集的成片。`)
    }
    return { send, held, warnings }
  }

  const fileLine = (item: Item): string => `· ${shownName(item.rel)}${item.episode === null ? '' : ` → 第 ${item.episode} 集`}`
  // Skipped files travel to the tool result structure as they are and reach prose only through this: a name cannot end the
  // （） early, pose as a reason, or add a line. A reason is this tool's own wording, so it stays as written.
  const skippedLine = (file: Skipped): string => `· ${shownName(file.name)}（${file.reason}）`
  function confirmationText(target: Target, plan: Plan, skipped: Skipped[], account: string | null): string {
    const total = plan.send.reduce((sum, { item }) => sum + item.size, 0)
    const lines = [`上传到剧壳：${target.kind === 'new' ? `新建《${target.title}》` : `第 ${target.id} 号剧《${target.drama.title}》`}，传 ${plan.send.length} 个文件，共 ${size(total)}`]
    lines.push(target.kind === 'new'
      ? `新建一部剧：《${target.title}》，${target.episodes} 集，${TYPE_LABELS[target.dramaType]}；用剧壳账号「${account ?? '你的账号'}」建，所属组由剧壳按这个账号定。`
      : `剧壳里的剧：第 ${target.id} 号《${target.drama.title}》，所属组：${group(target.drama)}，${target.drama.episodes ?? '?'} 集；剧壳里已有 ${target.files.length} 个文件。`)
    lines.push(...target.notes)
    let room = LISTED
    for (const kind of ORDER) {
      const items = plan.send.filter(({ item }) => item.kind === kind).map(({ item }) => item)
      if (items.length === 0) continue
      lines.push(`${LABELS[kind]} ${items.length} 个：`, ...items.slice(0, Math.max(0, room)).map(fileLine))
      if (items.length > room) lines.push(`· ……另有 ${items.length - Math.max(0, room)} 个`)
      room -= items.length
    }
    if (plan.held.length > 0) lines.push(`剧壳里已有、不再传：${plan.held.length} 个（${plan.held.slice(0, 10).map(({ item }) => shownName(item.rel)).join('、')}${plan.held.length > 10 ? ' 等' : ''}）`)
    lines.push(...plan.warnings.map(warning => `注意：${warning}`))
    if (skipped.length > 0) lines.push('不传：', ...skipped.slice(0, 30).map(skippedLine), ...skipped.length > 30 ? [`· ……另有 ${skipped.length - 30} 个`] : [])
    lines.push('传上去的文件不能在这里删除，只能到剧壳里处理。')
    return lines.join('\n')
  }

  function planView(target: Target, plan: Plan, skipped: Skipped[], account: string | null): Record<string, JsonValue> {
    const total = plan.send.reduce((sum, { item }) => sum + item.size, 0)
    return {
      drama: target.kind === 'new'
        ? { new: true, title: target.title, episodes: target.episodes, type: TYPE_LABELS[target.dramaType], account }
        : { id: target.id, title: target.drama.title, group: target.drama.group, episodes: target.drama.episodes,
          filesInShell: target.files.length },
      send: plan.send.slice(0, LISTED).map(({ item }) => ({
        name: item.rel, kind: LABELS[item.kind], ...item.episode === null ? {} : { episode: item.episode }, bytes: item.size })),
      ...plan.send.length > LISTED ? { sendNotListed: plan.send.length - LISTED } : {},
      totalBytes: total, total: size(total),
      ...plan.held.length > 0 ? { alreadyInShell: plan.held.length } : {},
      ...target.notes.length > 0 ? { changes: target.notes } : {},
      ...plan.warnings.length > 0 ? { warnings: plan.warnings } : {},
      ...notUploadedField(skipped),
    }
  }

  // Create the drama under the record's request; any failure that may have come after 剧壳 acted keeps the request in doubt.
  async function create(folder: string, record: UploadRecord, request: CreateRequest,
    signal: AbortSignal): Promise<MuseShellCreated | Refusal> {
    const doubt = refusal('create-uncertain', `建剧没有收到剧壳的结果，剧壳里可能已经建好了《${request.title}》。上传记录（${RECORD}）记着这次建剧，不要删；稍后再调一次，会先查清建没建成，不会再建一部。`)
    const forget = async (): Promise<void> => {
      record.create = null
      try { await writeRecord(folder, record) }
      catch (_error) { /* The request stays recorded; the next call asks the gateway, which knows nothing was created. */ }
    }
    try {
      return await paced(signal, async () => await client.shellCreate(request.requestId, { title: request.title, episode_count: request.episodes, drama_type: request.dramaType, market: 'domestic' }))
    } catch (error) {
      if (definite(error)) { await forget(); return refusal(error.code, guidance[error.code] ?? error.reason ?? '没有建成剧，稍后再试。') }
      let state
      try { state = await createState(request, signal) }
      catch (_error) { return doubt }
      if (state.state === 'none') { await forget(); return refusal('upstream-failed', '剧壳没有建成这部剧，稍后再调一次。') }
      if (state.state === 'uncertain' || state.dramaId === null) return doubt
      // The gateway recorded the drama; an unreadable answer for it still leaves the next call to settle the request.
      const made = await dramaOf(state.dramaId, signal).catch(() => null)
      return made === null ? doubt : { request_id: request.requestId, created: true, drama: made }
    }
  }

  ctx.tools.register(defineTool({
    name: SHELL_UPLOAD_TOOL, deferLoading: true,
    description: '把工作区里一个文件夹里做好的剧上传到剧壳（剧变的剧壳资源管理系统，连接器「剧壳」）：新建一部剧，或往本组已有的一部里加文件，再按类型传文件。'
      + '成片 mp4/mov/m4v 按文件名里的集数传（如「第3集.mp4」「03.mp4」「EP03_1080P.mp4」；认不出集数的成片不传）；剧本 docx/doc，或名字带「剧本」的 txt；字幕 srt，或名字带「字幕」的 txt；'
      + '海报和主角图 jpg/png/webp 的文件名或所在文件夹要带「海报/封面」或「主角/人物」；名字带「高光」的视频算高光。别的文件不传，结果里会列出原因。'
      + `建剧或上传前，工具会在会话中请求一次确认，内容包括目标剧和待传文件。已有剧列出编号、剧名和所属组，新建剧列出剧名、集数和剧壳账号。文件按类型列出名称和对应集号，超过 ${LISTED} 个的部分只显示数量。`
      + '文件直接从这台电脑传到剧壳的存储；剧壳里同名同内容的文件不重传；中断后再调一次会接着传到同一部剧，不会重复建剧。建剧没收到结果时会停下，请用户确认剧壳里有没有这部剧。不能删除或改剧壳里的任何东西。',
    parameters: {
      folder: { type: 'string', required: true, description: '工作区里的文件夹路径，里面放这部剧要传的文件（可以有一两层子文件夹）。' },
      title: { type: 'string', description: '新建时的剧名；不填就用文件夹名。往已有的剧里传时以剧壳里的剧名为准。' },
      episodes: { type: 'integer', description: '新建时的全剧集数；不填就按成片的最大集数算。' },
      drama_type: { type: 'string', enum: ['live_comic', 'anime', 'digital_human'], description: '新建时的类型：live_comic 真人漫剧（默认），anime 动漫剧目，digital_human 数字真人。' },
      drama_id: { type: 'string', description: '传到剧壳里本组已有的一部剧：填它的编号。不填时，这个文件夹传过就接着传到上次那部，没传过就新建。' },
      new_drama: { type: 'boolean', description: 'true 新建一部剧，即使这个文件夹已经传到过一部（上次那部不能用了，或上次建剧没收到结果、用户确认剧壳里没有时用）。' },
      dry_run: { type: 'boolean', description: 'true 只预览目标剧、待传文件和提醒，不请求确认，不建剧、不上传，也不改上传记录。' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: args.title ?? args.folder, kind: args.dry_run === true ? 'read' : 'execute' }),
    async execute(args, exec): Promise<JsonValue> {
      const signal = exec.signal
      let folder: string | undefined
      try {
        const cwd = exec.agent?.session.header.cwd
        if (cwd === undefined) return refusal('no-workspace', '需要在一个有工作目录的对话里上传。')
        const root = await realpath(cwd)
        const named = isAbsolute(args.folder) ? resolve(args.folder) : resolve(root, args.folder)
        let found: string
        try { found = await realpath(named) } catch (_error) { return refusal('invalid-input', `找不到文件夹 ${args.folder}。`) }
        if (!within(root, found) || found === root || !(await stat(found)).isDirectory()) return refusal('invalid-input', '只能上传当前工作区里的一个子文件夹。')
        if (args.drama_id !== undefined && args.new_drama === true) return refusal('invalid-input', 'drama_id 和 new_drama 只能用一个。')
        const wanted = args.drama_id?.trim()
        if (wanted !== undefined && wanted !== '' && !DRAMA_ID.test(wanted)) return refusal('invalid-input', 'drama_id 格式不对。')
        if (busy.has(found)) return refusal('busy', '这个文件夹正在上传，等上一次调用结束再调。')
        folder = found
        busy.add(folder)
        const { items, skipped } = await scan(folder)
        if (items.length === 0) return refusal('invalid-input', '文件夹里没有能传的文件（成片、剧本、字幕、海报、主角图）。', notUploadedField(skipped))
        const read = await readRecord(folder)
        if (read === 'unreadable' && !wanted) return refusal('record-unreadable', RECORD_UNREADABLE)
        const record = read === 'unreadable' ? emptyRecord() : read
        const me = await paced(signal, async () => await client.shellMe())
        const target = await targetOf(args, record, folder, items, signal)
        if (isRefusal(target)) return target
        if (target.kind === 'existing' && args.title?.trim() && normal(args.title) !== normal(target.drama.title))
          target.notes.push(`剧名以剧壳里的为准：《${target.drama.title}》；title 只在新建时用。`)
        const plan = await planFiles(target, record, items, signal)
        const view = planView(target, plan, skipped, me.name)
        // A dry run writes nothing, the folder's record included: it only says where the record would move.
        if (args.dry_run === true && target.kind === 'existing' && plan.send.length === 0) {
          return { state: 'plan', ...view, notes: ['这个文件夹的文件剧壳里都有了，没有要传的。',
            ...target.rebind ? [`去掉 dry_run 再调一次，只会把本地上传记录改指第 ${target.id} 号剧，无需确认，也不传文件。`] : []] }
        }
        // Nothing to send: the folder's record still moves to this drama, so the next call does not fall back to an older one.
        if (target.kind === 'existing' && plan.send.length === 0) {
          const notes = ['这个文件夹的文件剧壳里都有了。']
          if (target.rebind) {
            record.dramaId = target.id
            record.create = null
            try { await writeRecord(folder, record) }
            catch (_error) { notes.push(`上传记录写不进这个文件夹，记录还指着别的剧；以后调时请带 drama_id: "${target.id}"。`) }
          }
          return { state: 'ok', drama: { id: target.id, title: target.drama.title, group: target.drama.group }, uploaded: [],
            alreadyInShell: plan.held.length, ...target.notes.length > 0 ? { changes: target.notes } : {}, notes }
        }
        const recordable = await canWrite(folder)
        if (args.dry_run === true) {
          const warnings = [...plan.warnings, ...recordable ? [] : ['文件夹不能写，记不下上传进度：要先换到能写的文件夹才能传。']]
          return { state: 'plan', ...view, ...warnings.length > 0 ? { warnings } : {}, notes: ['去掉 dry_run 再调一次。检查通过后，工具会在会话中请用户确认本次计划，确认后才会建剧或上传。'] }
        }
        if (!recordable) return refusal('folder-read-only', READ_ONLY)
        const answer = await ask(exec, confirmationText(target, plan, skipped, me.name))
        if (!answer.go) return { state: 'not-confirmed', reason: answer.reason }
        let id: string, drama: MuseShellDramaInfo
        if (target.kind === 'new') {
          // Another run may have bound the folder while this one waited for the owner.
          const now = await readRecord(folder)
          if (now === 'unreadable' || now.dramaId !== record.dramaId || JSON.stringify(now.create) !== JSON.stringify(record.create))
            return refusal('busy', '等确认的时候，这个文件夹的上传记录被另一次上传改了，这次没有建剧。再调一次会按新的记录来。')
          const request = { requestId: target.requestId, title: target.title, episodes: target.episodes, dramaType: target.dramaType }
          record.dramaId = null
          record.create = request
          try { await writeRecord(folder, record) } catch (_error) { return refusal('folder-read-only', READ_ONLY) }
          const made = await create(folder, record, request, signal)
          if (isRefusal(made)) return made
          id = String(made.drama.id)
          // 剧壳's create answer may leave out the 所属组; the drama exists either way, so a failed read only leaves it unnamed.
          drama = made.drama.group === null ? await dramaOf(id, signal).catch(() => null) ?? made.drama : made.drama
          record.dramaId = id
          record.create = null
          try { await writeRecord(folder, record) }
          catch (_error) {
            return refusal('record-not-written', `剧已经在剧壳里建好（第 ${id} 号《${drama.title}》，所属组：${group(drama)}），但上传记录写不进文件夹，还没开始传文件。让文件夹能写以后再调一次，会接着传到这部剧。`, { drama: { id, title: drama.title, group: drama.group } })
          }
        } else {
          id = target.id
          drama = target.drama
          if (target.rebind) {
            record.dramaId = id
            record.create = null
            try { await writeRecord(folder, record) } catch (_error) { return refusal('record-not-written', '上传记录写不进文件夹，还没开始传文件。') }
          }
        }
        const uploaded: Array<{ name: string; kind: string; episode?: number; bytes: number; instant?: true }> = []
        const failed: Array<{ name: string; reason: string }> = [], uncertain: Array<{ name: string; reason: string }> = []
        const result = (state: string, notes: string[], extra: Record<string, JsonValue> = {}): Record<string, JsonValue> => ({
          state, drama: { id, title: drama.title, group: drama.group }, uploaded,
          ...plan.held.length ? { alreadyInShell: plan.held.length } : {},
          ...notUploadedField(skipped), failed,
          ...uncertain.length ? { uncertain } : {}, ...extra, notes })
        for (const planned of plan.send) {
          signal.throwIfAborted()
          const { item } = planned
          try {
            const print = planned.print ?? await fingerprint(item.path, signal)
            if (print.stats.size !== item.size) throw new FileChanged()
            const fields: MuseShellFileFields = { file_name: item.name, resource_type: item.kind, size: item.size, file_md5: print.hash,
              ...item.episode === null ? {} : { episode_no: item.episode } }
            const instant = await answered(signal, async () => await client.shellInstant(id, fields))
            const fileId = instant.hit ? instant.file?.id ?? null : await send(id, item, fields, print, signal)
            uploaded.push({ name: item.rel, kind: LABELS[item.kind], ...item.episode === null ? {} : { episode: item.episode },
              bytes: item.size, ...instant.hit ? { instant: true as const } : {} })
            record.files[item.rel] = { dramaId: id, md5: print.hash, size: item.size, fileId }
            try { await writeRecord(folder, record) }
            catch (_error) { return result('error', ['上传记录写不进文件夹，已经停下。让文件夹能写以后再调一次，会先对照剧壳里的文件，同名同内容的不会再传。'], { code: 'record-not-written' }) }
          } catch (error) {
            if (error instanceof MuseConnectorError && STOPPING.includes(error.code))
              return { ...result('error', [guidance[error.code] ?? '已停止上传。'], { code: error.code }), guidance: guidance[error.code] ?? '已停止上传。' }
            signal.throwIfAborted()
            const reason = error instanceof MuseConnectorError ? error.reason ?? error.code
              : error instanceof Error ? error.message : String(error)
            const list = error instanceof NoAnswer ? uncertain : failed
            list.push({ name: item.rel, reason: reason.slice(0, 120) })
          }
        }
        return result(failed.length || uncertain.length ? 'partial' : 'ok', [
          failed.length || uncertain.length ? '' : '整部剧已传到剧壳。',
          failed.length ? '有文件没传上，再调一次会只传没传上的。' : '',
          uncertain.length ? '有文件没收到剧壳的回答，可能已经登记了：再调一次会先对照剧壳里的文件，同名同内容的不会再传。' : '',
          skipped.length ? `${skipped.length} 个文件没有传：${skipped.slice(0, 5).map(file => `${shownName(file.name)}（${file.reason}）`).join('、')}${skipped.length > 5 ? ` 等 ${skipped.length} 个` : ''}。` : '',
        ].filter(Boolean))
      } catch (error) {
        if (signal.aborted) throw error
        if (error instanceof MuseConnectorError) return refusal(error.code, guidance[error.code] ?? error.reason ?? '没有完成，稍后再试。')
        return refusal('unavailable', '读文件或上传时出错，稍后再调一次会接着传。')
      } finally {
        if (folder !== undefined) busy.delete(folder)
      }
    },
  }))

  ctx.inject(['approval'], (scope) => {
    const approval = scope.get('approval')
    if (approval === undefined) return
    scope.effect(() => approval.allowMoneyAsks(SHELL_UPLOAD_TOOL), `muse-account: ${SHELL_UPLOAD_TOOL} asks under every policy`)
  })
}
