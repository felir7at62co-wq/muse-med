import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import { JubianError } from '@deepseek-ai/dsh-jubian'
import { MEDIA_LIMITS, parseMediaOrigin, SUCCESS_STATUSES } from '@deepseek-ai/dsh-jubian-api'
import { z } from 'zod'
import { downloadedMediaPath, mediaDownloadReceiptPath, resumeMediaDownload } from './media-download.ts'
import type {} from './generation-binding.ts'

const identity = z.number().int().positive()
const batchInput = z.object({
  method: z.literal('download_batch'),
  script_id: identity,
  project_dir: z.string().min(1),
  downloads: z.array(z.object({
    storyboard_id: identity,
    media_url: z.string().min(1).max(16384),
    output_path: z.string().min(1),
  }).strict()).min(1).max(8),
}).strict()
const sourceRead = z.object({
  sources: z.object({
    script_id: identity, storyboard_id: identity,
    sources: z.array(z.object({
      task_id: identity, subtask_id: identity, video_url: z.string(),
      status: z.enum(SUCCESS_STATUSES),
    })),
  }),
})
type Entry = z.infer<typeof batchInput>['downloads'][number]
type SourceIdentity = { task_id: number; subtask_id: number }
type PreparedEntry = Entry & { sourceDigest: string; sourceIdentity: SourceIdentity; path: string; receipt: string }
type SourceEvidence = { readonly urls: ReadonlyMap<string, SourceIdentity> }
const successfulReceipt = z.object({
  path: z.string(), kind: z.literal('video'), media_type: z.literal('video/mp4'),
  bytes: z.number().int().positive().max(MEDIA_LIMITS.video),
  sha256: z.string().regex(/^sha256:[a-f0-9]{64}$/u), source_sha256: z.hash('sha256'),
  download_receipt_path: z.string(), reused: z.boolean(),
})
type BatchProof = z.infer<typeof successfulReceipt> & SourceIdentity & {
  index: number
  storyboard_id: number
  requested_path: string
}
type BatchProofReceipt = { version: 1; script_id: number; output_root: string; items: BatchProof[] }
type ProjectBinding = (directory: string, script: number) => Promise<unknown>
type OwnedOutput = { path: string; verify: () => Promise<void> }

function invalid(detail: string): never { throw new JubianError('INVALID_ARGUMENT', detail) }

function digest(url: string): string { return createHash('sha256').update(url).digest('hex') }

function sourceKey(script: number, card: number): string { return `${script}:${card}` }

function samePath(first: string, second: string): boolean {
  return relative(first, second) === ''
}

function inside(root: string, path: string): boolean {
  const child = relative(root, path)
  return child !== '' && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child)
}

function absoluteLocalPath(path: string): string {
  if (!isAbsolute(path) || process.platform === 'win32' && !/^[A-Za-z]:[\\/]/u.test(path)) {
    invalid('批量下载需要本机绝对路径。')
  }
  const root = parse(path).root
  const parts = path.slice(root.length).split(/[\\/]/u)
  if (parts.some(part => !part || part === '.' || part === '..' || /[\u0000-\u001f:*?"<>|]|[ .]$/u.test(part))) {
    invalid('批量下载路径含有不明确的目录或文件名。')
  }
  if (process.platform === 'win32' && parts.some(part => /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part))) {
    invalid('批量下载不支持系统保留文件名。')
  }
  return resolve(path)
}

async function checkDirectory(root: string, path: string): Promise<void> {
  if (!samePath(root, path) && !inside(root, path)) invalid('批量下载目标不在已核项目目录内。')
  const info = await lstat(path)
  if (!info.isDirectory() || info.isSymbolicLink() || !samePath(path, await realpath(path))) {
    invalid('批量下载目录不存在、被替换或指向其他位置。')
  }
}

async function checkReceipt(path: string): Promise<void> {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.isSymbolicLink()) invalid('现有下载回执不是普通文件。')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

function ordinary(session: Session | undefined): session is Session {
  return session !== undefined && session.header.origin !== 'subagent' && !session.header.isSeeded
}

export async function captureMediaOutputRoot(ctx: Context, agent: Agent | undefined,
  signal: AbortSignal): Promise<OwnedOutput | undefined> {
  if (!agent || !ordinary(agent.session)) return
  const session = agent.session
  const authority = ctx.get('generationWorkspaceAuthority')
  const live = () => ctx.get('agents')?.get(agent.id) === agent
    && ctx.get('sessions')?.get(agent.id) === session
    && ctx.get('generationWorkspaceAuthority') === authority
  if (!authority || !live() || !session.header.cwd) return
  const identity = await authority.capture(session.id, signal).catch(() => {
    signal.throwIfAborted()
    return undefined
  })
  if (!identity || identity.sessionId !== session.id || !samePath(session.header.cwd, identity.workspacePath)) return
  const root = absoluteLocalPath(identity.workspacePath)
  const inWorkspace = () => {
    const directory = ctx.get('workingDirectory')?.get(session) ?? session.header.cwd
    return directory !== undefined && (samePath(root, directory) || inside(root, directory))
  }
  if (!inWorkspace()) return
  const verify = async () => {
    signal.throwIfAborted()
    if (!live() || !inWorkspace() || !isDeepStrictEqual(await authority.capture(session.id, signal), identity)) {
      invalid('原工作区归属或当前目录已改变，暂停本批取回。')
    }
    await checkDirectory(root, root)
    signal.throwIfAborted()
  }
  await verify()
  return { path: root, verify }
}

export class MediaDownloadBatch {
  private readonly evidence = new WeakMap<Session, { script: number; facts: Map<string, SourceEvidence> }>()
  private readonly proofReceipts = new WeakMap<object, BatchProofReceipt>()
  private readonly activeSingles = new Set<Promise<unknown>>()
  private barrier = Promise.resolve()

  beginSourceRead(session: Session | undefined, script: number | undefined, card: number | undefined) {
    if (!ordinary(session) || script === undefined || card === undefined) return
    let project = this.evidence.get(session)
    if (project?.script !== script) {
      project = { script, facts: new Map() }
      this.evidence.set(session, project)
    }
    const { facts } = project
    const key = sourceKey(script, card)
    const pending = { urls: new Map<string, SourceIdentity>() }
    facts.delete(key)
    facts.set(key, pending)
    while (facts.size > 256) {
      const oldest = facts.keys().next().value
      if (oldest === undefined) break
      facts.delete(oldest)
    }
    return (value: unknown) => {
      if (this.evidence.get(session) !== project || facts.get(key) !== pending) return
      const parsed = sourceRead.safeParse(value)
      if (!parsed.success || parsed.data.sources.script_id !== script || parsed.data.sources.storyboard_id !== card) return
      const urls = new Map<string, SourceIdentity>()
      const ambiguous = new Set<string>()
      for (const row of parsed.data.sources.sources) {
        const fingerprint = digest(row.video_url)
        if (urls.has(fingerprint)) ambiguous.add(fingerprint)
        urls.set(fingerprint, { task_id: row.task_id, subtask_id: row.subtask_id })
      }
      for (const fingerprint of ambiguous) urls.delete(fingerprint)
      facts.set(key, { urls })
    }
  }

  presentationMeta(raw: unknown) {
    if (raw === null || typeof raw !== 'object') return
    const proof = this.proofReceipts.get(raw)
    if (proof !== undefined) return { media_batch_downloads: proof }
  }

  single<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> {
    const task = this.barrier.then(() => { signal.throwIfAborted(); return run() })
    this.activeSingles.add(task)
    const remove = () => { this.activeSingles.delete(task) }
    void task.then(remove, remove)
    return task
  }

  download(raw: unknown, session: Session | undefined, bindProject: ProjectBinding, signal: AbortSignal,
    captureOutput?: () => Promise<OwnedOutput | undefined>) {
    const preceding = [this.barrier, ...this.activeSingles]
    const task = Promise.allSettled(preceding).then(async () => {
      signal.throwIfAborted()
      if (raw !== null && typeof raw === 'object') this.proofReceipts.delete(raw)
      const parsed = batchInput.safeParse(raw)
      if (!parsed.success || !ordinary(session)) invalid('批量下载只支持当前普通会话中已核原卡的免费视频。')
      const { script_id: script, project_dir: directory, downloads } = parsed.data
      const root = absoluteLocalPath(directory)
      const verifyProject = async () => {
        await checkDirectory(root, root)
        await checkReceipt(join(root, 'project_config.json'))
        await bindProject(root, script)
      }
      await verifyProject()
      const prepared: PreparedEntry[] = []
      const paths = new Set<string>()
      const urls = new Set<string>()
      const cards = new Set<number>()
      for (const entry of downloads) {
        signal.throwIfAborted()
        const source = digest(entry.media_url)
        const canonicalUrl = parseMediaOrigin(entry.media_url).href
        const sourceIdentity = this.evidence.get(session)?.facts.get(sourceKey(script, entry.storyboard_id))?.urls.get(source)
        if (urls.has(canonicalUrl) || cards.has(entry.storyboard_id) || sourceIdentity === undefined) {
          invalid('批量下载存在重复视频、卡片或缺少当前会话原卡来源，请只读核对后重试。')
        }
        const path = absoluteLocalPath(entry.output_path)
        const canonicalTarget = downloadedMediaPath(path, 'video/mp4')
        const pathKey = canonicalTarget.toLowerCase()
        if (paths.has(pathKey) || /-resume-[a-f0-9]{12}-\d+\.mp4$/iu.test(basename(canonicalTarget))) {
          invalid('批量下载目标存在同名、扩展名或恢复候选冲突。')
        }
        const receipt = mediaDownloadReceiptPath(path, 'video', source)
        cards.add(entry.storyboard_id)
        urls.add(canonicalUrl)
        paths.add(pathKey)
        prepared.push({ ...entry, sourceDigest: source, sourceIdentity, path, receipt })
      }
      const sourceCurrent = (entry: PreparedEntry) => isDeepStrictEqual(entry.sourceIdentity,
        this.evidence.get(session)?.facts.get(sourceKey(script, entry.storyboard_id))?.urls.get(entry.sourceDigest))
      const verifySources = () => {
        if (prepared.some(entry => !sourceCurrent(entry))) {
          invalid('预检期间原卡来源已改变，请重新核对。')
        }
      }
      let outputRoot = root
      let owned: OwnedOutput | undefined
      if (!prepared.every(entry => inside(root, entry.path))) {
        const candidate = await captureOutput?.()
        if (candidate !== undefined && prepared.every(entry => inside(candidate.path, entry.path))) {
          owned = candidate
          outputRoot = candidate.path
        } else {
          if (prepared.some(entry => inside(root, entry.path))) {
            invalid('本批混有项目内外目标，不能共用同一输出根。逐项沿用原 download，无需用户补填。')
          }
          await verifyProject()
          verifySources()
          signal.throwIfAborted()
          return {
            script_id: script, status: 'serial_fallback', downloaded: 0,
            results: prepared.map((entry, index) => ({ storyboard_id: entry.storyboard_id, index, status: 'not_started' })),
            next: { tool: 'jubian_media', method: 'download', media_kind: 'video', resume: true,
              entry_indices: prepared.map((_entry, index) => index) },
            reason: 'output_root_unverified',
            guidance: '未下载任何文件。直接按 entry_indices 顺序使用原 downloads 各项的 media_url、output_path 调用原生单条 download。保留原路径与 URL，无需用户补填或改变目录。',
          }
        }
      }
      await owned?.verify()
      for (const entry of prepared) {
        signal.throwIfAborted()
        await checkDirectory(outputRoot, dirname(entry.path))
        await checkReceipt(entry.receipt)
        await checkReceipt(entry.receipt + '.lock')
      }
      await verifyProject()
      await owned?.verify()
      verifySources()
      const results: Record<string, unknown>[] = prepared.map(entry => ({ storyboard_id: entry.storyboard_id, status: 'cancelled' }))
      const proofs: (BatchProof | undefined)[] = []
      let next = 0
      const isCancelled = () => signal.aborted
      const worker = async () => {
        while (!isCancelled() && next < prepared.length) {
          const index = next++
          const entry = prepared[index]
          if (entry === undefined) return
          try {
            const verify = async () => {
              signal.throwIfAborted()
              await verifyProject()
              await owned?.verify()
              await checkDirectory(outputRoot, dirname(entry.path))
              await checkReceipt(entry.receipt)
              await checkReceipt(entry.receipt + '.lock')
              if (!sourceCurrent(entry)) {
                invalid('原卡来源已改变，请重新核对。')
              }
              signal.throwIfAborted()
            }
            const receipt = await resumeMediaDownload(entry.media_url, 'video', entry.path, signal, undefined, undefined, verify)
            results[index] = { storyboard_id: entry.storyboard_id, status: 'downloaded', ...receipt }
            const proof = successfulReceipt.safeParse(receipt)
            if (proof.success && proof.data.source_sha256 === entry.sourceDigest
              && samePath(proof.data.download_receipt_path, entry.receipt) && inside(outputRoot, proof.data.path)) {
              proofs[index] = { index, storyboard_id: entry.storyboard_id, requested_path: entry.path,
                ...entry.sourceIdentity, ...proof.data }
            }
          } catch (error) {
            const cancelled = isCancelled()
            results[index] = { storyboard_id: entry.storyboard_id, status: cancelled ? 'cancelled' : 'failed',
              ...(cancelled ? {} : { error_code: error instanceof JubianError ? error.code : 'LOCAL_MEDIA_DOWNLOAD_FAILED' }) }
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(2, prepared.length) }, worker))
      if (raw !== null && typeof raw === 'object') {
        this.proofReceipts.set(raw, { version: 1, script_id: script, output_root: outputRoot,
          items: proofs.flatMap(proof => proof === undefined ? [] : [proof]) })
      }
      return { script_id: script, results }
    })
    this.barrier = task.then(() => undefined, () => undefined)
    return task
  }
}
