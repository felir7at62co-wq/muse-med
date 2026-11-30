/** `data_station_novel`: a fanqie or qimao book's original text from the data station, saved into the workspace as one TXT. */
import { createHash } from 'node:crypto'
import { lstat, mkdir, open, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import {
  MuseDataError, museDataFailure, type MuseDataFailure, type MuseDataNovelArtifact, type MuseDataNovelJob, type MuseDataNovelState,
  type MuseDataStationClient,
} from './data-station.ts'
import { stationGuidance } from './data-tools.ts'
import { novelToc } from './novel-toc.ts'

/** The station calls the tool makes. */
export type MuseNovelStation = Pick<MuseDataStationClient,
  'novel' | 'fetchNovel' | 'novelJob' | 'novelText' | 'novelChapters' | 'shelveNovel' | 'work'>

/** How long one call waits for a download it started or found running, and how often it looks. */
export interface MuseNovelToolOptions {
  readonly waitMs: number
  readonly pollMs: number
}

/** One call waits up to half a minute for a short book; a longer one reports progress and the model calls again. */
export const NOVEL_WAIT: MuseNovelToolOptions = { waitMs: 30_000, pollMs: 3_000 }
/** Workspace folder the books go in, one folder per book. */
export const NOVEL_FOLDER = '原著'
const NOVEL_ID = /^(?:fanqie|qimao):[0-9A-Za-z_-]{1,64}$/u
/** Most numbered names tried beside an existing file of the same book before giving up. */
const MAX_NAMES = 50
/** Longest folder and file name kept from a title, in code points. */
const TITLE_CHARS = 80

const failureGuidance: Record<MuseDataFailure, string> = {
  ...stationGuidance,
  'invalid-input': 'id 是数据站编号，形如 fanqie:7276384138653862966 或 qimao:1234567；先用 data_station_search 找到书再取。',
  'invalid-response': '数据站返回的原文没有通过校验（大小或摘要对不上），没有存进工作区。稍后重试。',
  unconfirmed: '没有收到数据站的确认，不知道下载有没有开始。稍后再调用一次看状态。',
}

const jobGuidance: Record<NonNullable<MuseDataNovelJob['errorCode']>, string> = {
  authorization_required: '来源要求授权：有付费或锁定的章节，数据站没有下成，也没有留下半本。换一本，或等数据站开全本模式后带 refresh: true 再取。',
  unavailable: '来源暂时取不到这本（下架、限流或网络）。过一会儿带 refresh: true 再取。',
  invalid_source: '来源返回的目录或正文没有通过数据站的校验，这一版没有发布。过一会儿带 refresh: true 再取。',
  storage_limit: '数据站的原文存储满了，要管理员清理以后才能下新书。',
}

function failed(error: unknown) {
  const code = museDataFailure(error).code
  return { state: 'error' as const, code, guidance: failureGuidance[code] }
}

/**
 * A title as one folder or file name on every desktop system: no separators, reserved or control characters.
 * @param title - The book or script title.
 * @param id - The station or library ID used when nothing of the title is left.
 * @returns The name, at most 80 code points.
 */
export function safeName(title: string, id: string): string {
  const cleaned = Array.from(title.replace(/[/\\:*?"<>|\p{Cc}]/gu, '_').trim().replace(/^\.+|[. ]+$/gu, '')).slice(0, TITLE_CHARS).join('')
  return cleaned === '' ? id.replace(':', '-') : cleaned
}

const sha256Of = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

/**
 * Make or reuse each folder of `parts` under the workspace root. A folder on the way that is a symbolic link or not a
 * folder is refused, so nothing is written outside the workspace.
 * @param root - The workspace root, already resolved.
 * @param parts - Folder names, outermost first.
 * @returns The innermost folder's path.
 */
export async function plainFolder(root: string, parts: readonly string[]): Promise<string> {
  let directory = root
  for (const part of parts) {
    directory = join(directory, part)
    const found = await lstat(directory).catch(() => undefined)
    if (found === undefined) await mkdir(directory)
    else if (!found.isDirectory() || found.isSymbolicLink()) throw new Error('Muse workspace: a folder on the way is not a plain folder')
  }
  return directory
}

/**
 * Write one book into `原著/<书名>/` under the workspace root. A folder on the way that is a symbolic link or not a folder is
 * refused. The same text already there is reused; another text of the same book gets a numbered name, so nothing is replaced.
 * @param root - The workspace root, already resolved.
 * @param name - The book's safe name.
 * @param bytes - The verified text.
 * @returns The path relative to the workspace, its number suffix, and whether that exact text was already there.
 */
async function writeBook(root: string, name: string, bytes: Uint8Array): Promise<{ path: string; suffix: string; existed: boolean }> {
  const directory = await plainFolder(root, [NOVEL_FOLDER, name])
  const digest = sha256Of(bytes)
  for (let index = 1; index <= MAX_NAMES; index += 1) {
    const suffix = index === 1 ? '' : `-${index}`
    const file = `${name}${suffix}.txt`
    const target = join(directory, file)
    const found = await lstat(target).catch(() => undefined)
    if (found !== undefined) {
      if (found.isFile() && !found.isSymbolicLink() && found.size === bytes.byteLength && sha256Of(await readFile(target)) === digest) {
        return { path: join(NOVEL_FOLDER, name, file), suffix, existed: true }
      }
      continue
    }
    const handle = await open(target, 'wx')
    try { await handle.writeFile(bytes) } catch (error) {
      await handle.close().catch(() => {})
      await rm(target, { force: true })
      throw error
    }
    await handle.close()
    return { path: join(NOVEL_FOLDER, name, file), suffix, existed: false }
  }
  throw new Error('Muse novel: no free file name')
}

/** Characters of the text without whitespace, the way the station counts a chapter's words. */
const charactersOf = (text: string): number => Array.from(text.replace(/\s/gu, '')).length

const pending = (job: MuseDataNovelJob) => ({
  state: 'downloading' as const, job: job.id, jobState: job.state, chapters: { done: job.completedChapters, total: job.totalChapters },
  guidance: `数据站正在下载原文（${job.completedChapters}/${job.totalChapters || '?'} 章）。过两三分钟用同一个 id 再调用一次，下完就会存进工作区。`,
})

/**
 * Register `data_station_novel`: fetch a fanqie or qimao book's original text through the data station as the signed-in
 * member and save it into the workspace, without passing the text through the model's context.
 * @param ctx - Context with the owning tool registry.
 * @param station - Account-token station transport owned by the plugin.
 * @param options - How long one call waits for a running download.
 */
export function mountMuseNovelTool(ctx: Context, station: MuseNovelStation, options: MuseNovelToolOptions): void {
  /** Wait for a job until it ends or the call's wait runs out. */
  async function follow(job: MuseDataNovelJob, signal: AbortSignal): Promise<MuseDataNovelJob> {
    const until = Date.now() + options.waitMs
    let current = job
    while ((current.state === 'queued' || current.state === 'running') && Date.now() + options.pollMs <= until) {
      await sleep(options.pollMs, undefined, { signal })
      current = await station.novelJob(current.id)
    }
    return current
  }

  /**
   * Write `目录.json` beside the TXT: the book, and each chapter's number, title, characters and line range. The station's own
   * titles place chapters exactly; without them headings in the text are used, and an index that does not find every
   * chapter is not written.
   */
  async function writeToc(root: string, name: string, suffix: string, text: string, artifact: MuseDataNovelArtifact,
    book: { title: string; author: string | null; workId: string }): Promise<{ path: string } | null> {
    const titles = await station.novelChapters(artifact.id).catch(() => null)
    const toc = novelToc(text, artifact.chapterCount, titles) ?? (titles === null ? null : novelToc(text, artifact.chapterCount, null))
    if (toc === null) return null
    const path = join(NOVEL_FOLDER, name, `目录${suffix}.json`)
    const target = join(root, path)
    const found = await lstat(target).catch(() => undefined)
    if (found !== undefined && (!found.isFile() || found.isSymbolicLink())) return null
    // The index is derived from the TXT beside it, so writing it again for the same TXT replaces only an earlier copy of itself.
    const index = { book, version: artifact.id, scope: artifact.scope, basis: toc.basis, chapters: toc.chapters }
    await writeFile(target, `${JSON.stringify(index, null, 1)}\n`)
    return { path }
  }

  async function save(exec: ToolRunContext, root: string, id: string, artifact: MuseDataNovelArtifact, running: MuseDataNovelJob | null) {
    const bytes = await station.novelText(artifact)
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch (_error) { throw new MuseDataError('invalid-response') }
    exec.signal.throwIfAborted()
    const name = safeName(artifact.fileName.replace(/\.txt$/u, ''), id)
    const written = await writeBook(root, name, bytes)
    // The station's page shelves a book after a verified download; the shelf is a convenience, so a refusal there changes nothing here.
    await station.shelveNovel(artifact.id).catch(() => {})
    const work = await station.work(id).catch(() => null)
    const book = { title: work?.title ?? name, author: work?.author ?? null, workId: id }
    const whole = artifact.scope === 'complete-book'
    const toc = await writeToc(root, name, written.suffix, text, artifact, book)
    return {
      state: 'saved' as const, path: written.path, ...book, chapters: artifact.chapterCount, characters: charactersOf(text),
      toc: toc === null ? null : toc.path,
      bytes: artifact.byteLength, scope: whole ? '完结整本' : `连载中，到 ${artifact.directoryObservedAt} 已发布的章节`,
      source: artifact.sourceUrl, version: artifact.id, ...written.existed ? { alreadyThere: true } : {},
      ...running === null ? {} : { newerDownload: running.id },
      guidance: `原文已${written.existed ? '在' : '存进'}工作区：${written.path}，${artifact.chapterCount} 章。正文没有经过模型的上下文，要读用读文件的工具；`
        + (toc === null ? '没能逐章定位，没有写章节目录；' : `章节目录在 ${toc.path}，每章有标题、字数和在 TXT 里的起止行号，按行号读需要的章；`)
        + (whole ? '这是完结的整本。' : '这本还在连载，存的是目前已发布的章节。')
        + (running === null ? '' : '数据站还有一次更新的下载在进行，下完后再调用一次能取到新版。'),
    }
  }

  ctx.tools.register(defineTool({
    name: 'data_station_novel', deferLoading: true,
    description: '取原小说：把番茄或七猫小说的原文从数据站取下来，存进当前工作区的 原著/<书名>/<书名>.txt，使用当前登录的 Muse 账号。'
      + '先用 data_station_search（platform 选 fanqie 或 qimao）找到书和它的 id。数据站已有校验过的版本就直接存；'
      + '没有就让数据站开始下载，这一次调用会等一会儿，没下完就回下载进度，过两三分钟用同一个 id 再调用。'
      + '存下的是整本一个 TXT，章节标题原样保留；旁边的 目录.json 写每章的标题、字数和在 TXT 里的起止行号，按行号读需要的章。'
      + '返回路径、书名、作者、数据站编号、章数、字数、是完结整本还是连载到目前为止。正文不进上下文，要读用读文件的工具。'
      + '有付费或锁定章节的书，来源可能不给，会说明原因。',
    parameters: {
      id: { type: 'string', required: true, description: '数据站编号，形如 fanqie:7276384138653862966 或 qimao:1234567。' },
      refresh: { type: 'boolean', description: 'true 时让数据站重新从来源下载最新版（连载书更新了、或上次下载失败后重试）；默认用数据站已有的版本。' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: args.id, kind: 'read' }),
    async execute(args, exec) {
      const id = args.id.trim()
      if (!NOVEL_ID.test(id)) return failed(new MuseDataError('invalid-input'))
      const cwd = exec.agent?.session.header.cwd
      if (cwd === undefined) return { state: 'error' as const, code: 'workspace-required', guidance: '要在一个有工作目录的对话里取原文，存进那个工作区。' }
      let root: string
      try { root = await realpath(cwd) } catch (_error) {
        return { state: 'error' as const, code: 'workspace-required', guidance: '当前对话的工作目录找不到了。' }
      }
      try {
        let state: MuseDataNovelState = await station.novel(id)
        const active = state.job !== null && (state.job.state === 'queued' || state.job.state === 'running') ? state.job : null
        if (state.artifact !== null && args.refresh !== true) return await save(exec, root, id, state.artifact, active)
        if (!state.available) {
          return { state: 'error' as const, code: 'novel-unavailable', guidance: '数据站现在取不了这本的原文：数据站的原文下载可能没打开，'
            + '或者这本的来源没接上。请用户找数据站管理员确认，或在数据站网页的原小说里试一下。' }
        }
        const job = active ?? (await station.fetchNovel(id)).job
        if (job === null) throw new MuseDataError('invalid-response')
        const ended = await follow(job, exec.signal)
        if (ended.state === 'failed') {
          const guidance = ended.errorCode === null ? '数据站这次没有下成。过一会儿带 refresh: true 再取。' : jobGuidance[ended.errorCode]
          return { state: 'error' as const, code: ended.errorCode ?? 'download-failed', guidance,
            ...state.artifact === null ? {} : { older: '数据站还有一份旧版本，不带 refresh 再调用就能存旧版。' } }
        }
        if (ended.state !== 'ready') return pending(ended)
        state = await station.novel(id)
        if (state.artifact === null || state.artifact.id !== ended.artifactId) throw new MuseDataError('invalid-response')
        return await save(exec, root, id, state.artifact, null)
      } catch (error) {
        if (exec.signal.aborted) throw error
        if (error instanceof MuseDataError || error instanceof z.ZodError) return failed(error)
        return { state: 'error' as const, code: 'write-failed', guidance: '原文存进工作区时失败了，没有留下半截文件。' }
      }
    },
  }))
}
