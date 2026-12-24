/**
 * `muse_script_fetch`: one version of a script-library script saved into the workspace as one Markdown file per episode.
 * A script on the console's 对照考试名单 comes without episodes and with the console's sentence, which the tool returns
 * as state `exam`.
 */
import { lstat, mkdir, open, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { callBotOf } from './call-labels.ts'
import { CONSOLE_FAILURES, OUTSIDE_READS, turnOf } from './console-tools.ts'
import { MuseConsoleError, museConsoleFailure, type MuseConsoleClient } from './console.ts'
import { plainFolder, safeName } from './novel-tools.ts'

/** Tool name the remix and adaptation skills call. */
export const SCRIPT_FETCH_TOOL = 'muse_script_fetch'
/** Workspace folder the fetched bases go in, one folder per script version. */
export const BASE_FOLDER = '底子'
/** Episodes the console returns per read. */
const PAGE = 20
/** Most episodes one script holds in the library. */
const MAX_EPISODES = 2000
/** Most text one fetch writes: the library's own hand-in limit, with room for JSON escaping. */
const MAX_BYTES = 8 * 1024 * 1024
/** Most numbered folders tried beside an existing folder of the same version before giving up. */
const MAX_NAMES = 50

// Keep a strict subset of the scripts.read outside view on every host. Only episode content goes to disk.
const episode = z.object({ order: z.number().int().min(0).max(1_000_000), content: z.string() })
const page = z.object({
  result: z.object({
    script: z.object({
      id: z.number().int(), title: z.string().max(400), kind: z.string().max(40).nullish(), work_id: z.string().max(200).nullish() }),
    exam: z.string().max(200).nullish(),
    episodes: z.object({
      version: z.number().int().min(1), total: z.number().int().min(0).max(MAX_EPISODES), episodes: z.array(episode).max(PAGE),
    }).nullable(),
  }),
})

/** Chinese characters only, the unit the production word counts use (800–1000, 600–800 per episode). */
const hanOf = (text: string): number => text.match(/\p{Script=Han}/gu)?.length ?? 0

type Episode = z.infer<typeof episode>

/** One episode's file: its name and text. */
interface EpisodeFile { readonly name: string; readonly text: string }

/** Old cloud providers expose only ability. A verified desktop call requires a login-bound reader. */
type ScriptReader = Pick<MuseConsoleClient, 'ability'> & Partial<Pick<MuseConsoleClient, 'forDesktop'>>
/** Check cancellation and the live turn during I/O, and re-read the login before accepting any result. */
interface FetchGuard {
  readonly signal: AbortSignal
  check(): void
  verify(): Promise<void>
}

/** Each episode file's name and text. */
const filesOf = (episodes: readonly Episode[]) => episodes.map(item => ({ name: `第${item.order}集.md`, text: item.content }))

/** Whether a folder holds exactly these files with exactly this text. */
async function same(folder: string, files: readonly EpisodeFile[],
  guard: FetchGuard): Promise<boolean> {
  const names = (await readdir(folder)).sort()
  if (names.join('\n') !== files.map(file => file.name).sort().join('\n')) return false
  for (const file of files) {
    guard.check()
    const found = await lstat(join(folder, file.name))
    if (!found.isFile() || found.isSymbolicLink() || await readFile(join(folder, file.name), { encoding: 'utf8', signal: guard.signal }) !== file.text) return false
  }
  return true
}

/**
 * Write the episodes into a new folder under `底子/`. The same version already there is reused; anything else of that name
 * keeps its place and the new folder gets a number. A failed write removes the folder it made.
 */
async function writeBase(root: string, name: string, files: readonly EpisodeFile[],
  guard: FetchGuard): Promise<{ path: string; existed: boolean }> {
  guard.check()
  const base = await plainFolder(root, [BASE_FOLDER])
  for (let index = 1; index <= MAX_NAMES; index += 1) {
    guard.check()
    const folder = index === 1 ? name : `${name}-${index}`
    const target = join(base, folder)
    const found = await lstat(target).catch(() => undefined)
    if (found !== undefined) {
      const reusable = found.isDirectory() && !found.isSymbolicLink() && await same(target, files, guard)
      if (reusable) {
        await guard.verify()
        return { path: join(BASE_FOLDER, folder), existed: true }
      }
      continue
    }
    await guard.verify()
    // Exclusive creation keeps another export's folder out of this call's rollback.
    await mkdir(target, { mode: 0o700 })
    try {
      for (const file of files) {
        guard.check()
        const handle = await open(join(target, file.name), 'wx', 0o600)
        try {
          guard.check()
          await handle.writeFile(file.text, { signal: guard.signal })
        } finally { await handle.close() }
      }
      await guard.verify()
    } catch (error) {
      await rm(target, { recursive: true, force: true })
      throw error
    }
    return { path: join(BASE_FOLDER, folder), existed: false }
  }
  throw new Error('Muse script fetch: no free folder name')
}

/**
 * Register `muse_script_fetch`: save one version of a script from the console's script library into the workspace, so a
 * remix, adaptation or refinement works from the files instead of passing the text through the model's context.
 * @param ctx - Context with the owning tool registry.
 * @param client - Console calls with the saved Muse sign-in.
 */
export function mountMuseScriptFetch(ctx: Context, client: ScriptReader): void {
  ctx.tools.register(defineTool({
    name: SCRIPT_FETCH_TOOL, deferLoading: true,
    description: '把剧本库里一本剧本的某一版整本取下来，存进当前工作区的 底子/<剧名>（剧本<编号>·第<版>版）/第N集.md，每集一个文件，正文原样。'
      + '换梗、改编、精修拿底子用：先用 muse_console_read 的 scripts.list 找到剧本编号（可以按出处、平台、标签、上线平台、授权筛），再调这个工具。'
      + '正文不进上下文，要读用读文件的工具。返回文件夹路径、集数、每集汉字数（最少、平均、最多）和总汉字数，'
      + '以及交稿时 parent 该写的 {scriptId, version}。权限和网页一样：看不了的剧本取不了。',
    parameters: {
      id: { type: 'integer', required: true, description: '剧本库里的剧本编号。' },
      version: { type: 'integer', description: '第几版；不填是当前版本。' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: `剧本 ${args.id}${args.version === undefined ? '' : ` 第${args.version}版`}`, kind: 'read' }),
    async execute(args, exec) {
      const badVersion = args.version !== undefined && (!Number.isSafeInteger(args.version) || args.version < 1)
      if (!Number.isSafeInteger(args.id) || args.id < 1 || badVersion) {
        return { state: 'failed' as const, code: 'invalid', guidance: 'id 是剧本库里的剧本编号（正整数）；version 不填是当前版本。' }
      }
      const cwd = exec.agent?.session.header.cwd
      if (cwd === undefined) return { state: 'failed' as const, code: 'workspace-required', guidance: '要在一个有工作目录的对话里取剧本，存进那个工作区。' }
      const who = turnOf(ctx, exec)
      if ((who === 'unknown' || who === 'elsewhere') && !OUTSIDE_READS.has('scripts.read')) {
        return { state: 'failed' as const, code: 'forbidden', guidance: CONSOLE_FAILURES.forbidden }
      }
      let desktop: MuseConsoleClient | undefined
      if (who === 'desktop') {
        try {
          if (client.forDesktop === undefined) throw new MuseConsoleError('forbidden')
          desktop = await client.forDesktop(exec.signal)
        } catch (error) {
          exec.signal.throwIfAborted()
          const { code } = museConsoleFailure(error)
          return { state: 'failed' as const, code, guidance: CONSOLE_FAILURES[code] }
        }
      }
      const reader = desktop ?? client
      const check = (): void => {
        exec.signal.throwIfAborted()
        if (desktop?.signal.aborted) throw new MuseConsoleError('sign-in-required', 'login_changed')
        if (who === 'desktop' && turnOf(ctx, exec) !== 'desktop') throw new MuseConsoleError('forbidden')
      }
      const guard: FetchGuard = {
        signal: desktop?.signal ?? exec.signal,
        check,
        async verify() {
          check()
          if (desktop !== undefined) await desktop.checkLogin()
          check()
        },
      }
      let root: string
      try { root = await realpath(cwd) } catch (_error) {
        exec.signal.throwIfAborted()
        return { state: 'failed' as const, code: 'workspace-required', guidance: '当前对话的工作目录找不到了。' }
      }
      const labels = { bot: callBotOf(ctx, exec.agent?.id) }
      try {
        const episodes: Episode[] = []
        let script: z.infer<typeof page>['result']['script'] | undefined
        let version = args.version
        let total = 0, bytes = 0, from = 0
        for (;;) {
          check()
          const answer = await reader.ability('scripts.read',
            { id: args.id, ...version === undefined ? {} : { version }, from, count: PAGE }, labels, exec.signal)
          await guard.verify()
          const read = page.parse(answer)
          if (read.result.script.id !== args.id) throw new MuseConsoleError('invalid-response')
          const exam = read.result.exam
          if (exam != null && exam !== '') return { state: 'exam' as const, id: read.result.script.id, title: read.result.script.title, guidance: exam }
          if (read.result.episodes === null) throw new MuseConsoleError('not-found')
          if ((version !== undefined && read.result.episodes.version !== version)
            || (script !== undefined && total !== read.result.episodes.total)) throw new MuseConsoleError('invalid-response')
          script ??= read.result.script
          // The first page fixes the version, so a new version saved while paging cannot mix into this one.
          version ??= read.result.episodes.version
          total = read.result.episodes.total
          for (const item of read.result.episodes.episodes) {
            bytes += Buffer.byteLength(item.content)
            if (bytes > MAX_BYTES) throw new MuseConsoleError('invalid-response')
            episodes.push(item)
          }
          const last = read.result.episodes.episodes.at(-1)
          if (last === undefined || episodes.length >= total) break
          from = last.order + 1
        }
        if (episodes.length !== total || new Set(episodes.map(item => item.order)).size !== total) {
          throw new MuseConsoleError('invalid-response')
        }
        if (total === 0) return { state: 'failed' as const, code: 'empty', guidance: '这一版没有任何一集，没有可存的。' }
        const name = `${safeName(script.title, `剧本${script.id}`)}（剧本${script.id}·第${version}版）`
        const written = await writeBase(root, name, filesOf(episodes), guard)
        const han = episodes.map(item => hanOf(item.content))
        const sum = han.reduce((all, count) => all + count, 0)
        return {
          state: 'saved' as const, path: written.path, title: script.title, episodes: total, ...written.existed ? { alreadyThere: true } : {},
          ...script.kind === null || script.kind === undefined ? {} : { kind: script.kind },
          ...script.work_id === null || script.work_id === undefined ? {} : { workId: script.work_id },
          han: { total: sum, min: Math.min(...han), avg: Math.round(sum / total), max: Math.max(...han) },
          parent: { scriptId: script.id, version },
          guidance: `剧本已${written.existed ? '在' : '存进'}工作区：${written.path}，${total} 集，每集一个 Markdown。正文没有经过模型的上下文，要读用读文件的工具。`
            + `拿它当底子交新稿时，parent 写 {scriptId: ${script.id}, version: ${version}}。`,
        }
      } catch (error) {
        exec.signal.throwIfAborted()
        if (desktop?.signal.aborted) return { state: 'failed' as const, code: 'sign-in-required', guidance: CONSOLE_FAILURES['sign-in-required'] }
        if (error instanceof MuseConsoleError) return { state: 'failed' as const, code: error.code, guidance: CONSOLE_FAILURES[error.code] }
        if (error instanceof z.ZodError) return { state: 'failed' as const, code: 'invalid-response', guidance: CONSOLE_FAILURES['invalid-response'] }
        return { state: 'failed' as const, code: 'write-failed', guidance: '剧本存进工作区时失败了，没有留下半截文件夹。' }
      }
    },
  }))
}
