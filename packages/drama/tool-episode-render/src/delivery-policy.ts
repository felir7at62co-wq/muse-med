/**
 * Validate persisted delivery metadata and resolve medium-specific output treatment.
 * @module @deepseek-ai/dsh-tool-episode-render/delivery-policy
 */

import { lstat, readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { DEFAULT_DELIVERY, ENDING_SECONDS, FONT_FAMILY_PATTERN, subtitleRenderStyle } from './delivery.ts'
import { parseSubtitleVisual } from './subtitle-visual.ts'
import { activeSubtitleVisual } from './subtitle-visual.ts'
import type { DeliveryAudio, DeliveryDraftStyle, DeliveryPolicy, DeliverySubtitle, DeliverySubtitleVisual, Timeline, TimelineDelivery, VisualMedium } from './types.ts'

/** Reject malformed explicit metadata instead of treating it as missing. */
function object(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${path} 必须是对象。请修正项目配置或重新运行 prepare。`)
  }
  return value as Record<string, unknown>
}

/** Identify project metadata that requires formal short-drama delivery evidence.
 * @param value - Parsed project_config.json; at least one recognized marker must be present.
 * @returns Whether a positive Jubian binding or version-one project bible identifies the project.
 */
export function isShortDramaProject(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  const bound = typeof row.jubian_script_id === 'number' && Number.isSafeInteger(row.jubian_script_id)
    && row.jubian_script_id > 0
  const bible = typeof row.project_bible === 'object' && row.project_bible !== null
    && !Array.isArray(row.project_bible) && 'schema_version' in row.project_bible && row.project_bible.schema_version === 1
  return bound || bible
}

/** Find the nearest short-drama project containing a working directory.
 * @param directory - Project or episode directory; its ancestors are checked up to the filesystem root.
 * @returns The nearest directory with recognized project metadata, or undefined for an unmarked workspace.
 * Invalid JSON does not establish scope; filesystem errors other than absence still reject the lookup.
 */
export async function findShortDramaProject(directory: string): Promise<string | undefined> {
  let current = resolve(directory)
  while (true) {
    const path = resolve(current, 'project_config.json')
    let text: string | undefined
    try { if ((await lstat(path)).isFile()) text = await readFile(path, 'utf8') }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (text !== undefined) {
      let config: unknown
      try { config = JSON.parse(text.replace(/^\uFEFF/u, '')) }
      catch (_error) { config = undefined }
      if (isShortDramaProject(config)) return current
    }
    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

/**
 * Select the product subtitle policy for portrait output.
 * @param enabled - Whether the deployment enforces its subtitle visual.
 * @param geometry - Output dimensions used to select the portrait policy.
 * @returns Whether the product visual replaces persisted subtitle styles.
 */
export function enforcePortraitSubtitleVisual(enabled: boolean | undefined, geometry: { width: unknown; height: unknown }): boolean {
  return enabled === true && typeof geometry.width === 'number' && typeof geometry.height === 'number'
    && geometry.height > geometry.width
}

/**
 * Select the enforced product subtitle visual for one output orientation.
 * @param enabled - Whether the deployment enforces its subtitle visuals.
 * @param geometry - Output dimensions; square output always keeps project styles.
 * @param portrait - Product visual for output taller than wide.
 * @param landscape - Product visual for output wider than tall; when omitted, landscape keeps project styles.
 * @returns The visual that replaces persisted subtitle styles, or undefined when project styles apply.
 */
export function enforcedSubtitleVisual(enabled: boolean | undefined, geometry: { width: unknown; height: unknown },
  portrait: DeliverySubtitleVisual | undefined, landscape?: DeliverySubtitleVisual): DeliverySubtitleVisual | undefined {
  if (enabled !== true || typeof geometry.width !== 'number' || typeof geometry.height !== 'number') return undefined
  return geometry.height > geometry.width ? portrait : geometry.width > geometry.height ? landscape : undefined
}

/** Read the only two supported medium selectors. */
function medium(value: unknown, path: string): VisualMedium {
  if (value !== 'animation_3d' && value !== 'photorealistic') {
    throw new Error(`${path} 必须是 animation_3d 或 photorealistic，收到 ${JSON.stringify(value)}。`)
  }
  return value
}

/** Validate one geometry value before ffmpeg consumes it. */
function positive(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${path} 必须是正整数。`)
  }
  return value
}

/** Validate a finite numeric override before passing it to ASS or ffmpeg. */
function bounded(value: unknown, path: string, minimum: number, maximum: number, exclusiveMinimum = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value)
    || (exclusiveMinimum ? value <= minimum : value < minimum) || value > maximum) {
    throw new Error(`${path} 必须是${exclusiveMinimum ? '大于' : '不小于'} ${String(minimum)} 且不大于 ${String(maximum)} 的有限数值。`)
  }
  return value
}

/** Preserve explicit empty overrides, except obsolete style-only sections under product enforcement. */
function subtitle(value: unknown, path: string, height: number, ignoreStyle = false): DeliverySubtitle | undefined {
  if (ignoreStyle && (typeof value !== 'object' || value === null || Array.isArray(value))) return undefined
  const row = object(value, path)
  if (!ignoreStyle && Object.hasOwn(row, 'font_family') && (typeof row.font_family !== 'string' || !FONT_FAMILY_PATTERN.test(row.font_family))) {
    throw new Error(`${path}.font_family 必须是非空 ASS 字体名，不能包含逗号或换行；字体须已安装或在 fontsDir 中提供。`)
  }
  if (Object.hasOwn(row, 'require_no_punctuation') && typeof row.require_no_punctuation !== 'boolean') {
    throw new Error(`${path}.require_no_punctuation 必须是布尔值。`)
  }
  if (Object.hasOwn(row, 'require_speech_coverage') && typeof row.require_speech_coverage !== 'boolean') {
    throw new Error(`${path}.require_speech_coverage 必须是布尔值。`)
  }
  const selected: DeliverySubtitle = {
    ...(!ignoreStyle && Object.hasOwn(row, 'font_family') ? { font_family: row.font_family as string } : {}),
    ...(!ignoreStyle && Object.hasOwn(row, 'font_size_px')
      ? { font_size_px: bounded(row.font_size_px, `${path}.font_size_px`, 0, Number.MAX_SAFE_INTEGER, true) } : {}),
    ...(!ignoreStyle && Object.hasOwn(row, 'margin_bottom_px')
      ? { margin_bottom_px: bounded(row.margin_bottom_px, `${path}.margin_bottom_px`, 0, height) } : {}),
    ...(typeof row.require_no_punctuation === 'boolean' ? { require_no_punctuation: row.require_no_punctuation } : {}),
    ...(typeof row.require_speech_coverage === 'boolean' ? { require_speech_coverage: row.require_speech_coverage } : {}),
  }
  return ignoreStyle && Object.keys(selected).length === 0 ? undefined : selected
}

/** Parse explicit linear gains without treating zero as an omitted value. */
function audio(value: unknown, path: string): DeliveryAudio {
  const row = object(value, path)
  if (Object.hasOwn(row, 'require_music_decision') && typeof row.require_music_decision !== 'boolean') {
    throw new Error(`${path}.require_music_decision 必须是布尔值。`)
  }
  return {
    ...(Object.hasOwn(row, 'master_gain') ? { master_gain: bounded(row.master_gain, `${path}.master_gain`, 0, 8) } : {}),
    ...(Object.hasOwn(row, 'bgm_gain') ? { bgm_gain: bounded(row.bgm_gain, `${path}.bgm_gain`, 0, 8) } : {}),
    ...(typeof row.require_music_decision === 'boolean' ? { require_music_decision: row.require_music_decision } : {}),
  }
}

/** Parse explicit editor-unit typography without installing or resolving fonts. */
function draftStyle(value: unknown, path: string, ignoreSubtitleStyle = false): DeliveryDraftStyle {
  const row = object(value, path)
  const watermark = Object.hasOwn(row, 'watermark') ? object(row.watermark, `${path}.watermark`) : undefined
  const body = !ignoreSubtitleStyle && Object.hasOwn(row, 'subtitle') ? object(row.subtitle, `${path}.subtitle`) : undefined
  if (body !== undefined && Object.hasOwn(body, 'font_family')
    && (typeof body.font_family !== 'string' || body.font_family.trim().length === 0
      || body.font_family.trim().length > 128 || /[\p{Cc}]/u.test(body.font_family))) {
    throw new Error(`${path}.subtitle.font_family 必须是去除首尾空白后长度 1–128 且不含控制字符的字体名。`)
  }
  return {
    ...(watermark === undefined ? {} : { watermark: {
      ...(Object.hasOwn(watermark, 'font_size_ui')
        ? { font_size_ui: bounded(watermark.font_size_ui, `${path}.watermark.font_size_ui`, 0, 100, true) } : {}),
    } }),
    ...(body === undefined ? {} : { subtitle: {
      ...(typeof body.font_family === 'string' ? { font_family: body.font_family.trim() } : {}),
      ...(Object.hasOwn(body, 'font_size_ui')
        ? { font_size_ui: bounded(body.font_size_ui, `${path}.subtitle.font_size_ui`, 0, 100, true) } : {}),
      ...(Object.hasOwn(body, 'border_width_ui')
        ? { border_width_ui: bounded(body.border_width_ui, `${path}.subtitle.border_width_ui`, 0, 100) } : {}),
      ...(Object.hasOwn(body, 'transform_y')
        ? { transform_y: bounded(body.transform_y, `${path}.subtitle.transform_y`, -1, 1) } : {}),
    } }),
  }
}

/** Reject a positive output size that rounds to zero in the actual ASS representation. */
function assertRepresentableSubtitle(delivery: TimelineDelivery, path: string): void {
  if (activeSubtitleVisual(delivery) !== undefined) {
    const style = subtitleRenderStyle(delivery)
    if (Object.values(style).some(value => !Number.isFinite(value))
      || style.font_size_design <= 0 || style.font_size_output_px <= 0) {
      throw new Error(`${path}.subtitle_visual 的字号或描边在实际画幅换算后不可表达；`
        + '请使用可换算为有限值及正 ASS 字号的参考高度与字号（ASS 字号精度为 0.001 设计单位）。')
    }
  }
  if (delivery.subtitle?.font_size_px !== undefined && subtitleRenderStyle(delivery).font_size_design <= 0) {
    throw new Error(`${path}.subtitle.font_size_px 在 ${String(delivery.width)}×${String(delivery.height)} 输出画幅下`
      + '换算后为 0 ASS 设计单位，无法表达正字号；请使用换算后可保留为正数的字号（ASS 字号精度为 0.001 设计单位）。')
  }
}

/**
 * Parse a complete timeline delivery snapshot.
 * @param value - The delivery JSON value; absence is handled by the caller.
 * @param path - File and field named in diagnostics.
 * @param ignoreSubtitleStyles - Ignore obsolete subtitle styles when the product enforces its own visual.
 * @param ignoreDraftSubtitleStyle - Ignore obsolete draft-body styling while retaining the watermark.
 * @returns Validated medium and geometry.
 */
export function parseTimelineDelivery(
  value: unknown, path: string, ignoreSubtitleStyles = false, ignoreDraftSubtitleStyle = ignoreSubtitleStyles,
): TimelineDelivery {
  const row = object(value, path)
  const width = positive(row.width, `${path}.width`)
  const height = positive(row.height, `${path}.height`)
  const fps = positive(row.fps, `${path}.fps`)
  if (width % 2 !== 0 || height % 2 !== 0) throw new Error(`${path} 的 width 和 height 必须是偶数（H.264 yuv420p）。`)
  if (fps > 240) throw new Error(`${path}.fps 不得超过 240。`)
  if (Object.hasOwn(row, 'require_source_review') && typeof row.require_source_review !== 'boolean') {
    throw new Error(`${path}.require_source_review 必须是布尔值。`)
  }
  const minSourceShortEdge = Object.hasOwn(row, 'min_source_short_edge_px')
    ? positive(row.min_source_short_edge_px, `${path}.min_source_short_edge_px`) : undefined
  if (minSourceShortEdge !== undefined && minSourceShortEdge > 16384) {
    throw new Error(`${path}.min_source_short_edge_px 不得超过 16384。`)
  }
  const selectedSubtitle = Object.hasOwn(row, 'subtitle')
    ? subtitle(row.subtitle, `${path}.subtitle`, height, ignoreSubtitleStyles) : undefined
  const delivery: TimelineDelivery = {
    ...(row.reference_body_only === true ? { reference_body_only: true } : {}),
    ...(Object.hasOwn(row, 'visual_medium') ? { visual_medium: medium(row.visual_medium, `${path}.visual_medium`) } : {}),
    width, height, fps,
    ...(typeof row.require_source_review === 'boolean' ? { require_source_review: row.require_source_review } : {}),
    ...(minSourceShortEdge === undefined ? {} : { min_source_short_edge_px: minSourceShortEdge }),
    ...(selectedSubtitle === undefined ? {} : { subtitle: selectedSubtitle }),
    ...(!ignoreSubtitleStyles && Object.hasOwn(row, 'subtitle_visual')
      ? { subtitle_visual: parseSubtitleVisual(row.subtitle_visual, `${path}.subtitle_visual`) } : {}),
    ...(Object.hasOwn(row, 'audio') ? { audio: audio(row.audio, `${path}.audio`) } : {}),
    ...(Object.hasOwn(row, 'draft_style') ? { draft_style: draftStyle(row.draft_style, `${path}.draft_style`, ignoreDraftSubtitleStyle) } : {}),
  }
  assertRepresentableSubtitle(delivery, path)
  return delivery
}

/**
 * Snapshot project settings before media work, using legacy geometry only for omitted fields.
 * @param project - Absolute project root.
 * @param defaultVisual - Deployment visual used when no project style is specified, or always when enforced.
 * @param enforceSubtitleVisual - Ignore project subtitle styles without changing their persisted configuration.
 * @param outputGeometry - Actual selected timeline geometry when this differs from the project geometry.
 * @param landscapeVisual - Enforced product visual for landscape output; omitted keeps landscape project styles.
 * @returns Validated settings from project_config.json.project_bible, or legacy defaults.
 */
export async function readProjectDelivery(
  project: string, defaultVisual?: DeliverySubtitleVisual, enforceSubtitleVisual = false,
  outputGeometry?: Pick<TimelineDelivery, 'width' | 'height'>, landscapeVisual?: DeliverySubtitleVisual,
): Promise<TimelineDelivery> {
  if (enforceSubtitleVisual && defaultVisual === undefined) {
    throw new Error('产品字幕视觉配置缺失。')
  }
  const path = resolve(project, 'project_config.json')
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { ...DEFAULT_DELIVERY, ...(defaultVisual === undefined ? {} : { subtitle_visual: defaultVisual }) }
    }
    throw error
  }
  const config = object(JSON.parse(text.replace(/^\ufeff/, '')), path)
  if (!Object.hasOwn(config, 'project_bible')) {
    return { ...DEFAULT_DELIVERY, ...(defaultVisual === undefined ? {} : { subtitle_visual: defaultVisual }) }
  }
  const bible = object(config.project_bible, `${path}.project_bible`)
  const geometry = Object.hasOwn(bible, 'delivery') ? object(bible.delivery, `${path}.project_bible.delivery`) : {}
  const selectedGeometry = outputGeometry ?? {
    width: geometry.width ?? DEFAULT_DELIVERY.width, height: geometry.height ?? DEFAULT_DELIVERY.height,
  }
  const enforcedVisual = enforcedSubtitleVisual(enforceSubtitleVisual, selectedGeometry, defaultVisual, landscapeVisual)
  const enforced = enforcedVisual !== undefined
  const visual = enforceSubtitleVisual && !enforced ? undefined : enforcedVisual ?? defaultVisual
  const delivery = parseTimelineDelivery({
    ...DEFAULT_DELIVERY,
    ...(bible.visual_medium === 'photorealistic' && typeof config.jubian_script_id === 'number'
      && Number.isSafeInteger(config.jubian_script_id) && config.jubian_script_id > 0
      && process.env.MUSE_REFERENCE_BODY_ONLY_PROJECT_ID === String(config.jubian_script_id)
      ? { reference_body_only: true } : {}),
    ...(Object.hasOwn(geometry, 'width') ? { width: geometry.width } : {}),
    ...(Object.hasOwn(geometry, 'height') ? { height: geometry.height } : {}),
    ...(Object.hasOwn(geometry, 'fps') ? { fps: geometry.fps } : {}),
    ...(Object.hasOwn(geometry, 'require_source_review') ? { require_source_review: geometry.require_source_review } : {}),
    ...(Object.hasOwn(geometry, 'min_source_short_edge_px') ? { min_source_short_edge_px: geometry.min_source_short_edge_px } : {}),
    ...(Object.hasOwn(geometry, 'subtitle') ? { subtitle: geometry.subtitle } : {}),
    ...(!enforced && Object.hasOwn(geometry, 'subtitle_visual') ? { subtitle_visual: geometry.subtitle_visual } : {}),
    ...((enforced || (!Object.hasOwn(geometry, 'subtitle_visual') && !Object.hasOwn(geometry, 'subtitle'))) && visual !== undefined
      ? { subtitle_visual: visual } : {}),
    ...(Object.hasOwn(geometry, 'audio') ? { audio: geometry.audio } : {}),
    ...(Object.hasOwn(geometry, 'draft_style') ? { draft_style: geometry.draft_style } : {}),
    ...(Object.hasOwn(bible, 'visual_medium') ? { visual_medium: bible.visual_medium } : {}),
  }, `${path}.project_bible.delivery`, enforced, enforced)
  return enforced && visual !== undefined ? { ...delivery, subtitle_visual: visual } : delivery
}

/**
 * Choose treatment from an explicit medium, never from style text or aspect ratio.
 * @param delivery - Validated geometry and optional medium.
 * @returns Ending, mark, and any legacy warning.
 */
export function deliveryPolicyFor(delivery: TimelineDelivery = DEFAULT_DELIVERY): DeliveryPolicy {
  const animation = delivery.visual_medium === 'animation_3d'
  return {
    delivery,
    addWatermark: !animation,
    endingSeconds: animation || delivery.visual_medium === 'photorealistic' && delivery.reference_body_only ? 0 : ENDING_SECONDS,
    warnings: delivery.visual_medium === undefined
      ? ['未设置 visual_medium，沿用旧版交付：保留「内容由AI生成」标记与 2 秒片尾；请在 project_bible 明确设置媒介后重跑 prepare。']
      : [],
  }
}

/**
 * Resolve a timeline snapshot against the current project's explicit medium.
 * @param project - Absolute project root.
 * @param snapshot - Delivery metadata read from the timeline, if present.
 * @param defaultVisual - Deployment visual used as a fallback, or always when enforcement is enabled.
 * @param enforceSubtitleVisual - Ignore saved subtitle style sections for this output only.
 * @param landscapeVisual - Enforced product visual for landscape output; omitted keeps landscape project styles.
 * Subtitle, audio and draft-style sections inherit independently: an empty saved section resets it.
 * A nonempty draft-style snapshot also inherits an omitted watermark without changing its subtitles.
 * Omitted fields inside the selected section retain deployment/legacy defaults.
 * @returns Snapshot geometry and selected sections, or legacy geometry when absent.
 * @throws {Error} When project and snapshot explicitly select different media.
 */
export async function resolveDeliveryPolicy(
  project: string, snapshot?: TimelineDelivery, defaultVisual?: DeliverySubtitleVisual, enforceSubtitleVisual = false,
  landscapeVisual?: DeliverySubtitleVisual,
): Promise<DeliveryPolicy> {
  const selectedGeometry = snapshot ?? DEFAULT_DELIVERY
  const enforcedVisual = enforcedSubtitleVisual(enforceSubtitleVisual, selectedGeometry, defaultVisual, landscapeVisual)
  const enforced = enforcedVisual !== undefined
  const current = await readProjectDelivery(project, enforced ? defaultVisual : undefined, enforced, selectedGeometry,
    enforced ? landscapeVisual : undefined)
  if (snapshot?.visual_medium !== undefined && current.visual_medium !== undefined
    && snapshot.visual_medium !== current.visual_medium) {
    throw new Error('时间线 delivery.visual_medium 与 project_bible.visual_medium 冲突；请重跑 prepare，禁止沿用旧时间线。')
  }
  const visualMedium = snapshot?.visual_medium ?? current.visual_medium
  const savedDraftStyle = snapshot?.draft_style
  const selectedDraftStyle = savedDraftStyle === undefined ? current.draft_style
    : Object.keys(savedDraftStyle).length > 0 && savedDraftStyle.watermark === undefined && current.draft_style?.watermark !== undefined
      ? { ...savedDraftStyle, watermark: current.draft_style.watermark } : savedDraftStyle
  const { reference_body_only: _previous, ...savedGeometry } = snapshot ?? DEFAULT_DELIVERY
  const selected: TimelineDelivery = {
    ...savedGeometry,
    ...(current.reference_body_only ? { reference_body_only: true } : {}),
    ...(visualMedium === undefined ? {} : { visual_medium: visualMedium }),
    ...(snapshot?.require_source_review !== undefined || current.require_source_review === undefined
      ? {} : { require_source_review: current.require_source_review }),
    ...(snapshot?.min_source_short_edge_px !== undefined || current.min_source_short_edge_px === undefined
      ? {} : { min_source_short_edge_px: current.min_source_short_edge_px }),
    ...(snapshot?.subtitle !== undefined || current.subtitle === undefined ? {} : { subtitle: current.subtitle }),
    ...(snapshot?.subtitle_visual !== undefined || current.subtitle_visual === undefined
      ? {} : { subtitle_visual: current.subtitle_visual }),
    ...(snapshot?.audio !== undefined || current.audio === undefined ? {} : { audio: current.audio }),
    ...(selectedDraftStyle === undefined ? {} : { draft_style: selectedDraftStyle }),
  }
  const fallback = enforceSubtitleVisual && !enforced ? undefined : enforcedVisual ?? defaultVisual
  let delivery: TimelineDelivery = selected.subtitle_visual === undefined && selected.subtitle === undefined
    && fallback !== undefined ? { ...selected, subtitle_visual: fallback } : selected
  if (enforcedVisual !== undefined) {
    const { subtitle: _oldSubtitle, subtitle_visual: _oldVisual, ...rest } = selected
    const selectedSubtitle = _oldSubtitle === undefined ? undefined
      : subtitle(_oldSubtitle, 'delivery.subtitle', selected.height, true)
    delivery = { ...rest, subtitle_visual: enforcedVisual,
      ...(selectedSubtitle === undefined ? {} : { subtitle: selectedSubtitle }) }
  }
  // A legacy timeline may retain different geometry from the current project.
  // Validate the inherited margin against the frame that will actually be rendered.
  if (delivery.subtitle?.margin_bottom_px !== undefined) {
    bounded(delivery.subtitle.margin_bottom_px, 'delivery.subtitle.margin_bottom_px', 0, delivery.height)
  }
  assertRepresentableSubtitle(delivery, 'delivery')
  return deliveryPolicyFor(delivery)
}

/**
 * Refuse a 3D timeline whose declared body ends before or after its actual clips.
 * @param timeline - Parsed timeline retaining its declared body_end.
 * @param policy - Effective medium, including an explicit project-only selection.
 */
export function assertBodyOnlyAnimation(timeline: Timeline, policy: DeliveryPolicy): void {
  if (policy.delivery.visual_medium === 'animation_3d' && timeline.declaredBodyEndSeconds !== undefined
    && Math.round(timeline.declaredBodyEndSeconds * 1_000_000) !== Math.round(timeline.bodyEndSeconds * 1_000_000)) {
    throw new Error('animation_3d 时间线的 body_end 与镜头结束不一致，可能已包含片尾；请仅保留正片镜头并重跑 prepare。')
  }
}
