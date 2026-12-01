/** Export screenplay Markdown with the Desktop's bundled Python and python-docx. */
import { execFile } from 'node:child_process'
import type { BigIntStats } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { describeScriptContamination, scanScriptContamination } from '@deepseek-ai/dsh-muse-account/script-contamination'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { resolvePrimaryRuntime } from '@deepseek-ai/dsh-tool-workspace-dependencies'
import type {} from '@deepseek-ai/dsh-tool-present'
import { sha256, validateAcceptedStoryEvidence, validateStoryApprovalLog } from '@deepseek-ai/dsh-screenplay-project'
import { resolveTrustedVideoEvidence } from '@deepseek-ai/dsh-tool-video-inspect'
import { approveVideoMarkdown, validateVideoDelivery, verifyWordBody, type StoryEvidenceVerifier } from './video-delivery.ts'

/** Word layout of episode headings: `continuous` runs episodes on, `page_per_episode` starts each episode after the first on a new page. */
export type EpisodeLayout = 'continuous' | 'page_per_episode'

/** Accepted `EpisodeLayout` values, shared by the tool schema and runtime validation. */
export const episodeLayouts = ['continuous', 'page_per_episode'] as const satisfies readonly EpisodeLayout[]

/**
 * Choose the Word layout for one export.
 * @param requested - Per-call `episode_layout` argument; omission selects the deployment layout.
 * @param config - Deployment configuration; omitted `episodeLayout` means `continuous`.
 * @returns The validated layout passed to Python.
 * @throws Error when the raw configuration or argument is not an accepted layout.
 */
export function resolveEpisodeLayout(requested: EpisodeLayout | undefined, config: Pick<Config, 'episodeLayout'>): EpisodeLayout {
  const layout: unknown = requested ?? config.episodeLayout ?? 'continuous'
  const accepted = episodeLayouts.find(value => value === layout)
  if (accepted === undefined) throw new Error(`episode_layout must be one of ${episodeLayouts.join(', ')}`)
  return accepted
}

/** Application-owned Word export limits and runtime. */
export interface Config {
  /** Deployment-selected creative review policy; omission preserves strict managed-project approval. */
  reviewMode?: 'strict' | 'advisory'
  /** Bundled primary runtime, read in place without installing packages. */
  source: string
  /** Maximum total Markdown input bytes. */
  maxInputBytes: number
  /** Python process deadline in milliseconds. */
  timeoutMs: number
  /** Maximum bytes read from managed project and delivery records. */
  maxProjectBytes: number
  /** Deployment default for episode headings in Word; omission selects `continuous`. */
  episodeLayout?: EpisodeLayout
}

/** Source files in delivery order and their Word destination. */
export interface ScreenplayDocxInput {
  inputs: readonly string[]
  output: string
  /** Explicitly replace an existing Word file after validation and backup. */
  overwrite?: boolean
  /** Managed video or refinement project when exporting outside its conventional final directory. */
  project?: string
  /** Per-export override of the configured episode layout. */
  episode_layout?: EpisodeLayout
}

interface ScreenplayDocxResult {
  output: string
  output_sha256?: string
  archived_output?: string
}

function receiptPath(wordPath: string): string {
  return `${wordPath}.screenplay.json`
}

async function destinationInfo(path: string): Promise<BigIntStats | undefined> {
  try { return await lstat(path, { bigint: true }) }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
}

function sameDestination(before: BigIntStats | undefined, after: BigIntStats | undefined): boolean {
  if (before === undefined || after === undefined) return before === after
  return before.dev === after.dev && before.ino === after.ino && before.size === after.size
    && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs
}

/** Retain the previous copy without moving the published Word file out of the way. */
async function replaceWord(output: string, staged: string, original: BigIntStats,
  originalReceipt: BigIntStats | undefined, checked: boolean, signal: AbortSignal): Promise<string> {
  const directory = await mkdtemp(join(dirname(output), `_旧版-${new Date().toISOString().slice(0, 10)}-`))
  const backup = join(directory, basename(output))
  const receipt = receiptPath(output)
  await copyFile(output, backup)
  if (originalReceipt !== undefined) await copyFile(receipt, receiptPath(backup))
  const recovery = join(dirname(staged), 'previous.screenplay.json')
  if (originalReceipt !== undefined) await copyFile(receiptPath(backup), recovery)
  if (!sameDestination(original, await destinationInfo(output))
    || !sameDestination(originalReceipt, await destinationInfo(receipt))) {
    throw Error(`Word output changed during re-export; no replacement applied. Backup: ${backup}`)
  }
  signal.throwIfAborted()
  if (checked) await rename(receiptPath(staged), receipt)
  try {
    await rename(staged, output)
  } catch (error) {
    if (checked) {
      try {
        if (originalReceipt === undefined) await rm(receipt)
        else await rename(recovery, receipt)
      } catch (restoreError) {
        throw new AggregateError([error, restoreError], `Word replacement and receipt recovery failed. Backup: ${backup}`)
      }
    }
    throw error
  }
  return backup
}

/**
 * Convert script files and verify explicit replacements before publication.
 * @param input - Absolute Markdown paths in episode order, a DOCX path, and optional replacement and layout settings.
 * @param config - Bundled runtime and resource limits.
 * @param signal - Caller cancellation, forwarded to the conversion process.
 * @param verifyStoryEvidence - Host-only persisted video receipt verification for story projects.
 * @returns Output path, and for an explicit replacement the new digest and previous version's path.
 */
export async function exportScreenplayDocx(input: ScreenplayDocxInput, config: Config, signal?: AbortSignal,
  verifyStoryEvidence?: StoryEvidenceVerifier): Promise<ScreenplayDocxResult> {
  signal?.throwIfAborted()
  const episodeLayout = resolveEpisodeLayout(input.episode_layout, config)
  if (!input.inputs.length || input.inputs.some(path => !isAbsolute(path) || extname(path).toLowerCase() !== '.md')
    || !isAbsolute(input.output) || extname(input.output).toLowerCase() !== '.docx') {
    throw new Error('Use absolute .md input paths and an absolute .docx output path')
  }
  let size = 0
  for (const path of input.inputs) {
    const stat = await lstat(path)
    if (!stat.isFile()) throw new Error('Each Markdown input must be a regular file')
    size += stat.size
  }
  if (size > config.maxInputBytes) throw new Error('Markdown inputs exceed the export size limit')
  const contaminated: string[] = []
  for (const path of input.inputs) {
    const findings = scanScriptContamination(await readFile(path, { encoding: 'utf8', ...signal === undefined ? {} : { signal } }))
    if (findings.length > 0) contaminated.push(describeScriptContamination(path, findings))
  }
  if (contaminated.length > 0) throw new Error(`script_contamination: 没有导出。${contaminated.join(' ')}`)
  if (input.overwrite !== true && await destinationInfo(input.output) !== undefined) {
    throw new Error('Word output already exists; choose a new versioned path')
  }
  await mkdir(dirname(input.output), { recursive: true })
  const cancellation = signal ?? new AbortController().signal
  return await withFileLock(input.output, () => exportLocked(input, config, episodeLayout, cancellation, verifyStoryEvidence),
    { signal: cancellation, waitMs: config.timeoutMs })
}

async function exportLocked(input: ScreenplayDocxInput, config: Config, episodeLayout: EpisodeLayout,
  signal: AbortSignal, verifyStoryEvidence?: StoryEvidenceVerifier): Promise<ScreenplayDocxResult> {
  const prior = await destinationInfo(input.output)
  if (prior !== undefined) {
    if (input.overwrite !== true) throw new Error('Word output already exists; choose a new versioned path')
    if (!prior.isFile()) throw Error('Word replacement requires an existing regular file')
  }
  const approved = await approveVideoMarkdown(input.inputs, input.output, config.maxProjectBytes,
    input.project, verifyStoryEvidence, config.reviewMode)
  const priorReceipt = prior === undefined && approved === undefined ? undefined : await destinationInfo(receiptPath(input.output))
  if (approved !== undefined && prior === undefined && priorReceipt !== undefined) {
    throw Error('Word verification record already exists; choose a new versioned path')
  }
  if (prior !== undefined && priorReceipt !== undefined && (!priorReceipt.isFile() || approved === undefined)) {
    throw Error('Word replacement requires a regular verification record and newly verified managed content')
  }
  if (prior === undefined) {
    await convertWord(input, input.output, config, episodeLayout, signal, approved, verifyStoryEvidence)
    return { output: input.output }
  }
  const stage = await mkdtemp(join(dirname(input.output), '.screenplay-reexport-'))
  try {
    const staged = join(stage, basename(input.output))
    await convertWord(input, staged, config, episodeLayout, signal, approved, verifyStoryEvidence)
    const outputHash = sha256(await readFile(staged, { signal }))
    const archived = await replaceWord(input.output, staged, prior, priorReceipt, approved !== undefined, signal)
    return { output: input.output, output_sha256: outputHash, archived_output: archived }
  } finally {
    // An antivirus or editor handle may keep the isolated stage briefly open on Windows.
    // Cleanup does not change the outcome of publishing the Word file.
    await rm(stage, { recursive: true, force: true, maxRetries: 2 }).catch(() => {})
  }
}

async function convertWord(input: ScreenplayDocxInput, output: string, config: Config, episodeLayout: EpisodeLayout,
  signal: AbortSignal, approved: Awaited<ReturnType<typeof approveVideoMarkdown>>,
  verifyStoryEvidence?: StoryEvidenceVerifier): Promise<void> {
  const pinned: { contents: string[]; hashes: string[] } | undefined = config.reviewMode === 'advisory'
    ? { contents: [], hashes: [] } : undefined
  if (pinned !== undefined) {
    let bytes = 0
    for (const path of input.inputs) {
      const body = await readFile(path, { signal })
      bytes += body.length
      if (bytes > config.maxInputBytes) throw Error('Markdown inputs exceed the export size limit')
      pinned.contents.push(new TextDecoder('utf-8', { fatal: true }).decode(body))
      pinned.hashes.push(sha256(body))
    }
  }
  const runtime = await resolvePrimaryRuntime(config.source)
  const script = await readFile(new URL('../skills/office-support/export_docx.py', import.meta.url), 'utf8')
  await new Promise<void>((resolveRun, reject) => {
    let failure: Error | null = null
    const child = execFile(runtime.python, ['-c', script], {
      signal, windowsHide: true, timeout: config.timeoutMs, maxBuffer: 65536,
      env: { ...process.env, PYTHONUTF8: '1' },
    }, (error) => { failure = error })
    child.once('close', () => {
      if (failure) reject(new Error(`Word export failed: ${failure.message}`))
      else resolveRun()
    })
    child.stdin?.on('error', () => { /* execFile reports process failure through its callback. */ })
    child.stdin?.end(JSON.stringify({ inputs: input.inputs, output, episode_layout: episodeLayout, max_input_bytes: config.maxInputBytes,
      ...(pinned !== undefined ? { contents: pinned.contents } : approved === undefined ? {} : { contents: approved.contents }) }))
  })
  if (pinned !== undefined) {
    const outputHash = sha256(await readFile(output, { signal }))
    await verifyWordBody(output, pinned.contents, config, signal)
    if (sha256(await readFile(output, { signal })) !== outputHash) throw Error('video_delivery_changed: Word 文件在核对期间变更。')
    for (const [index, path] of input.inputs.entries()) {
      if (sha256(await readFile(path, { signal })) !== pinned.hashes[index]) throw Error('source_changed: Markdown 文件在转换期间变更。')
    }
  }
  if (approved !== undefined) {
    await writeFile(receiptPath(output), `${JSON.stringify({ version: 1,
      output_sha256: sha256(await readFile(output)), episodes: approved.episodes }, null, 2)}\n`, { flag: 'wx' })
    await validateVideoDelivery([output], config, signal, {
      requireRefinementPair: false, ...(verifyStoryEvidence === undefined ? {} : { verifyStoryEvidence }),
    })
  }
}

/** Cordis plugin identity. */
export const name = 'screenplay-docx'
/** Register only after the Host tool service is available. */
export const inject = ['tools']

/**
 * Add direct Markdown-to-Word delivery to the Desktop Office composition.
 * @param ctx - Host tool registry.
 * @param config - Application runtime and conversion limits.
 */
export function apply(ctx: Context, config: Config): void {
  let evidenceContext: Context | undefined
  ctx.inject(['fs', 'attachments', 'sessions', 'sessionQuery', 'llm'], (scope) => {
    evidenceContext = scope
    scope.effect(() => () => { if (evidenceContext === scope) evidenceContext = undefined })
  })
  const verify = (signal: AbortSignal): StoryEvidenceVerifier => (project) => {
    const scope = evidenceContext
    if (scope === undefined) throw Error('story_video_evidence_pending: 正式故事交付需要Host来源、附件和Session查询服务。')
    return validateAcceptedStoryEvidence(project,
      (input, persisted) => resolveTrustedVideoEvidence(scope, undefined, input, signal, persisted),
      candidate => validateStoryApprovalLog(scope, project, candidate, signal))
  }
  ctx.on('deliverables/validate', (files, signal) => validateVideoDelivery(files, config, signal, { verifyStoryEvidence: verify(signal) }))
  ctx.tools.register(defineTool({
    name: 'screenplay_export_docx',
    description: '将剧本 Markdown 转为 Word 交付。按 inputs 顺序合并多集，保留场次、人物、▲动作、对白和 OS/VO；转换标题与加粗，其他 Markdown 写法按原文保留。逐段核对导出正文，默认保留已有文件。'
      + (config.reviewMode === 'advisory' ? '导出不要求批准候选；返稿差异可通过manuscript_revision查看。编写或修改后的剧本交付须核对最终DOCX当前版本再调用present；未登记的文件在present时按核对结果自动登记，没有一致审校的登记为草稿，卡片说明由程序按标签填写。' : '受管项目沿用其严格候选验收与交付检查。')
      + '格式沿系统提示词，Word 操作使用 office-docx；会话的技能目录有 muse-manuscript-delivery 时，导出前先用 skill 工具加载它（未加载时本调用会被拒绝，读完后原样重发）；生成后检查排版，再用 present 交付实际 DOCX。'
      + '要调整各集排版，使用 episode_layout 重新导出，不要另写脚本改 DOCX。明确需要替换同一路径时传 overwrite: true，工具会先核对新件，留存旧件后替换。'
      + '任务要求只导出、不登记交付时（如分集子任务把 Word 交回主控），设 register:false：照常导出并返回路径，不计入待交付文件、不触发交付提醒，也不再为它调用 manuscript_revision delivery 或 present。',
    parameters: {
      inputs: { type: 'array', required: true, items: { type: 'string' }, description: '绝对路径的 .md 文件，按交付集数顺序排列；使用本次实际正文。' },
      output: { type: 'string', required: true, description: '项目 final/ 下的绝对 .docx 路径；默认须使用新文件名。' },
      overwrite: { type: 'boolean', description: '显式替换已存在的 Word。先校验新件并留存旧件，返回备份路径与新件 SHA-256。' },
      episode_layout: { type: 'string', enum: [...episodeLayouts],
        description: '各集排版：continuous 各集连排（默认，按部署配置），page_per_episode 每集另起一页；只在用户明确要求时改。' },
      register: { type: 'boolean', description: '默认 true：导出的 Word 计入本任务待交付文件，之后登记并 present。false 只导出不登记。' },
      project: { type: 'string', description: config.reviewMode === 'advisory'
        ? '可选的 screenplay_project 项目路径；不作为内容审校或候选批准前提。'
        : '视频转剧本的 screenplay_project 项目文件；跨目录导出也保留验收绑定。普通文档转换无需填写。' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        output: { type: 'string', required: true }, output_sha256: { type: 'string' }, archived_output: { type: 'string' },
      } },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute: ({ register: _register, ...args }, exec) => exportScreenplayDocx(args, config, exec.signal, verify(exec.signal)),
    presentCall: () => ({ card: 'generic', title: 'Export screenplay to Word', kind: 'edit' }),
  }))
}
