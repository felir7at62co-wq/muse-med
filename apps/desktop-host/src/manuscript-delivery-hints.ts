/** Next-step text appended to manuscript delivery refusals: each names the exact `manuscript_revision` call that clears the gate. */

/** Why a file has no review that a `reviewed` declaration can rest on. */
export type ReviewGap =
  | { kind: 'missing' }
  | { kind: 'unfinished'; reason: string; unknowns: number }
  | { kind: 'issues'; overflow: boolean }
  | { kind: 'stale' }

/** Why a video-sourced file has no passing source review. */
export type SourceGap =
  | { kind: 'overflow' }
  | { kind: 'missing' }
  | { kind: 'failing'; reasons: readonly string[] }

const TASK = '<本轮用户要求与审校目标，写明保留项>'
const DRAFT_NOTE = '<尚未核实的范围或待解决问题>'
const FINISH = '审校一致后重新调用 manuscript_revision delivery，再把返回的 files[].label 原样作为 present 的 description 重新调用 present。'

function call(args: Record<string, unknown>): string {
  return `manuscript_revision ${JSON.stringify(args)}`
}

/** The `continuity` call that reviews one file. */
function continuityCall(path: string): string {
  return call({ action: 'continuity', task: TASK, documents: [{ role: 'current', path }] })
}

/** The `delivery` call that registers one file as an explicit draft. */
function draftCall(path: string, videoSource: boolean): string {
  return call({ action: 'delivery', delivery_mode: 'draft', candidate_paths: [path], note: DRAFT_NOTE,
    ...videoSource ? { source_mode: 'video', video_dir: '<本剧原片目录>' } : {} })
}

/**
 * Say what to call next for a file whose review cannot back a `reviewed` declaration.
 * @param path - The file path as the caller wrote it; the examples repeat it.
 * @param gap - What is wrong with the file's review.
 * @returns A sentence that begins with `下一步：`.
 */
export function reviewNext(path: string, gap: ReviewGap): string {
  const review = continuityCall(path)
  const revision = '修订已有稿件时 current 填所选原稿路径，再加 {"role":"candidate","path":"' + path + '"}；Word 交付须审校最终 .docx 本身，不能沿用 Markdown 的审校。'
  const draft = `不想审校时改用 ${draftCall(path, false)}。`
  switch (gap.kind) {
    case 'missing':
      return `下一步：「${path}」的当前版本还没有 continuity 审校结果（文件每次改动后旧审校都作废）。调用 ${review}，${revision}${FINISH}${draft}`
    case 'unfinished':
      return `下一步：审校没有得出可交付的结论（reason: ${gap.reason}${gap.unknowns > 0 ? `，${gap.unknowns} 项未知` : ''}）。`
        + `先原样重试 ${review} 一次；仍不完成时缩小 documents 的 episodes 或 lines 范围分批审校。${FINISH}${draft}`
    case 'issues':
      return gap.overflow
        ? `下一步：未解决的审校问题已超出记录上限。在新任务里分批审校，或改用 ${draftCall(path, false)} 如实交付草稿。`
        : `下一步：审校还有未解决的问题。按审校返回的准确引文逐处修正并保存文件，再对修改后的文件重新调用 ${review}。${FINISH}确实无法解决时改用 ${draftCall(path, false)}。`
    case 'stale':
      return `下一步：审校之后文件、批注或要求已变化，旧审校作废。对「${path}」的最终版本重新调用 ${review}。${FINISH}${draft}`
    default:
      return assertNever(gap)
  }
}

/**
 * Say what to call next when a file is presented without a delivery declaration.
 * @param path - The file path as the caller wrote it.
 * @param reviewed - Whether the file's current version already has a consistent review.
 * @param videoSource - Whether the task requires a video source review, which `delivery` must name.
 * @returns A sentence that begins with `下一步：`.
 */
export function declareNext(path: string, reviewed: boolean, videoSource: boolean): string {
  const video = videoSource ? { source_mode: 'video', video_dir: '<本剧原片目录>' } : {}
  const declare = call({ action: 'delivery', delivery_mode: 'reviewed', candidate_paths: [path], ...video })
  const label = '然后把返回的 files[].label 原样作为 present 的 description，重新调用 present。'
  if (reviewed) return `下一步：「${path}」当前版本已有一致的审校，调用 ${declare}，${label}`
  return `下一步：「${path}」当前版本还没有 continuity 审校结果。要声明已复核：先调用 ${continuityCall(path)}，一致后调用 ${declare}；`
    + `要如实交付草稿：直接调用 ${draftCall(path, videoSource)}。${label}`
}

/**
 * Say what to call next when a declaration or its file no longer matches the bytes on disk.
 * @param path - The file path as the caller wrote it.
 * @param videoSource - Whether the task requires a video source review.
 * @returns A sentence that begins with `下一步：`.
 */
export function redeclareNext(path: string, videoSource: boolean): string {
  return `下一步：对「${path}」的最终文件重新调用 ${continuityCall(path)}，一致后重新调用 manuscript_revision delivery（reviewed）；`
    + `或直接调用 ${draftCall(path, videoSource)} 声明草稿。然后用新返回的 files[].label 作 description 重新调用 present。`
}

/**
 * Say what to call next when a video-sourced file has no passing source review.
 * @param path - The file path as the caller wrote it.
 * @param gap - What is wrong with the file's source reviews.
 * @returns A sentence that begins with `下一步：`.
 */
export function sourceNext(path: string, gap: SourceGap): string {
  const review = call({ action: 'source_fidelity', task: TASK, documents: [{ role: 'current', path }],
    video_sources: [{ review_id: '<video_inspect 返回的 review_id>', start_seconds: '<起始秒>', end_seconds: '<结束秒>',
      draft_lines: { start: '<起始行>', end: '<结束行>' }, frame_ids: ['<已记录的缓存帧 id>'] }] })
  const fill = '尖括号处换成实际值，每个选区的非空正文行都要对应；改稿时 documents 同 continuity，把最终稿设为 candidate。'
  const draft = `不做来源核对时改用 ${draftCall(path, true)} 如实交付草稿。`
  switch (gap.kind) {
    case 'overflow':
      return `下一步：来源核对记录已超出上限。在新任务里分批重新核对，或改用 ${draftCall(path, true)} 如实交付草稿。`
    case 'missing':
      return `下一步：本文件还没有来源核对记录。调用 ${review}，${fill}通过后重新调用 manuscript_revision delivery（source_mode:"video"）。${draft}`
    case 'failing':
      return `下一步：已有的来源核对未通过（${gap.reasons.join('；')}）。补齐看帧或缩小 draft_lines 范围后，对同一原片重新调用 ${review}，${fill}`
        + `通过后重新调用 manuscript_revision delivery。${draft}`
    default:
      return assertNever(gap)
  }
}

/**
 * Say what to call next when the saved source review no longer matches the file or its sources.
 * @param path - The file path as the caller wrote it.
 * @returns A sentence that begins with `下一步：`.
 */
export function sourceRecheckNext(path: string): string {
  return `下一步：对「${path}」的最终文件和现在的来源重新调用 manuscript_revision source_fidelity（参数同上一次，video_sources 换成现在的 review_id 与帧），`
    + `通过后重新调用 manuscript_revision delivery；或改用 ${draftCall(path, true)} 声明草稿。`
}

/**
 * Say what to call next when reviewed lines have no source mapping.
 * @param lines - The reviewed non-empty line numbers without a source mapping, joined for display.
 * @returns A sentence that begins with `下一步：`.
 */
export function mappingNext(lines: string): string {
  return `下一步：再调用 manuscript_revision source_fidelity，让 video_sources 的 draft_lines 覆盖第 ${lines} 行；`
    + '或缩小 continuity 的 documents（lines 或 episodes）到已有来源对应的范围，重新审校后再 delivery。'
}

function assertNever(value: never): never {
  throw new Error(`Unhandled gap ${JSON.stringify(value)}`)
}
