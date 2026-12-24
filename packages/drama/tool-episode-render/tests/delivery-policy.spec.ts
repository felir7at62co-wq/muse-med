/** Explicit medium selection, persisted snapshots, and legacy fallbacks. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_DELIVERY, audioMixFilter, deliveryScaleFilter, subtitleBurnFilter } from '../src/delivery.ts'
import { assertBodyOnlyAnimation, deliveryPolicyFor, findShortDramaProject, isShortDramaProject, parseTimelineDelivery, readProjectDelivery, resolveDeliveryPolicy } from '../src/delivery-policy.ts'
import { buildAssDocument } from '../src/subtitles.ts'
import { appendClips, formatTimelineDocument, parseTimelineDocument } from '../src/timeline.ts'

const temporary: string[] = []
afterEach(() => { vi.unstubAllEnvs() })
afterEach(async () => { await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true }))) })
async function project(bible?: unknown): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'drama-delivery-policy-'))
  temporary.push(path)
  if (bible !== undefined) await writeFile(join(path, 'project_config.json'), JSON.stringify({ project_bible: bible }))
  return path
}
it('only omits the fixed ending for the configured live project and keeps the AI mark', async () => {
  const path = await project()
  const config = { jubian_script_id: 12345, project_bible: { visual_medium: 'photorealistic' } }
  await writeFile(join(path, 'project_config.json'), JSON.stringify(config))
  vi.stubEnv('MUSE_REFERENCE_BODY_ONLY_PROJECT_ID', '12345')
  const snapshot = await readProjectDelivery(path)
  expect(snapshot.reference_body_only).toBe(true)
  await expect(resolveDeliveryPolicy(path, snapshot)).resolves.toMatchObject({ endingSeconds: 0, addWatermark: true })
  vi.stubEnv('MUSE_REFERENCE_BODY_ONLY_PROJECT_ID', '12346')
  await expect(resolveDeliveryPolicy(path, snapshot)).resolves.toMatchObject({ endingSeconds: 2, addWatermark: true })
})

const animation = { width: 1920, height: 1080, fps: 30, visual_medium: 'animation_3d' } as const
const fonts = { subtitleFontFamily: 'SimHei', watermarkFontFamily: 'Microsoft YaHei' }

it('finds the nearest marked ancestor without treating unmarked or malformed child metadata as a scope reset', async () => {
  const root = await project(), child = join(root, '第26集'), leaf = join(child, 'draft')
  await mkdir(leaf, { recursive: true })
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 5933 }))
  await writeFile(join(child, 'project_config.json'), '{broken')
  expect(await findShortDramaProject(leaf)).toBe(root)
  await writeFile(join(child, 'project_config.json'), JSON.stringify({ project_bible: { schema_version: 1 } }))
  expect(await findShortDramaProject(leaf)).toBe(child)
})

it('leaves unmarked directories and directory-shaped configuration paths outside short-drama scope', async () => {
  const root = await project()
  await mkdir(join(root, 'project_config.json'))
  expect(await findShortDramaProject(root)).toBeUndefined()
})

it.each([
  null, [], 'project', {}, { jubian_script_id: 0 }, { jubian_script_id: 1.5 }, { jubian_script_id: '5933' },
  { project_bible: null }, { project_bible: [] }, { project_bible: { delivery: {} } }, { project_bible: { schema_version: 2 } },
])('does not infer a short-drama project without a recognized marker: %j', (config) => {
  expect(isShortDramaProject(config)).toBe(false)
})

it.each([
  { jubian_script_id: 5933 }, { project_bible: { schema_version: 1 } },
  { jubian_script_id: 5933, project_bible: { delivery: {} } },
  { jubian_script_id: 'legacy', project_bible: { schema_version: 1 } },
])('recognizes a short-drama project independently of legacy delivery settings: %j', (config) => {
  expect(isShortDramaProject(config)).toBe(true)
})

describe('delivery metadata', () => {
  it('captures an explicitly requested source short-edge target separately from output geometry', async () => {
    const path = await project({ delivery: { width: 1440, height: 2560, min_source_short_edge_px: 1080 } })
    const delivery = await readProjectDelivery(path)
    expect(delivery.min_source_short_edge_px).toBe(1080)
    expect(delivery.width).toBe(1440)
    const text = formatTimelineDocument({ ...appendClips([1_000_000]), delivery })
    expect(parseTimelineDocument(JSON.parse(text), 't.json').delivery).toEqual(delivery)
    const legacy = { width: 720, height: 1280, fps: 30 }
    expect((await resolveDeliveryPolicy(path, legacy)).delivery).toMatchObject({ ...legacy, min_source_short_edge_px: 1080 })
    const captured = { ...legacy, min_source_short_edge_px: 720 }
    expect((await resolveDeliveryPolicy(path, captured)).delivery).toMatchObject(captured)
    expect((await resolveDeliveryPolicy(await project(), captured)).delivery).toMatchObject(captured)
  })
  it('round trips only explicit project subtitle and audio fields into the timeline', async () => {
    const delivery = { ...animation, subtitle: { font_family: 'Noto Sans CJK SC', font_size_px: 30, margin_bottom_px: 18,
      require_no_punctuation: true, require_speech_coverage: true },
    audio: { master_gain: 1, bgm_gain: 0, require_music_decision: true } }
    const selected = await readProjectDelivery(await project({ visual_medium: 'animation_3d', delivery }))
    expect(selected).toEqual(delivery)
    const text = formatTimelineDocument({ ...appendClips([1_000_000]), delivery: selected })
    expect(parseTimelineDocument(JSON.parse(text), 't.json').delivery).toEqual(delivery)
    expect(await readProjectDelivery(await project({ delivery: { subtitle: {}, audio: {} } })))
      .toEqual({ ...DEFAULT_DELIVERY, subtitle: {}, audio: {} })
  })
  it.each([
    { require_source_review: 'true' },
    { min_source_short_edge_px: 0 }, { min_source_short_edge_px: 720.5 }, { min_source_short_edge_px: 16385 },
    { min_source_short_edge_px: '1080' },
    { subtitle: null }, { subtitle: [] }, { subtitle: 'large' }, { audio: null }, { audio: [] },
    { subtitle: { font_family: null } }, { subtitle: { font_family: ' ' } },
    { subtitle: { font_family: 'font,injected' } }, { subtitle: { font_family: 'font\nStyle: forged' } },
    // An ASS header is line-based and comma-separated; a control character ends the name
    // where the parser does not expect it.
    { subtitle: { font_family: 'font\u0000' } }, { subtitle: { font_family: 'font\tName' } },
    { subtitle: { font_size_px: null } }, { subtitle: { font_size_px: '30' } },
    { subtitle: { font_size_px: 0 } }, { subtitle: { font_size_px: -1 } },
    { subtitle: { font_size_px: Infinity } }, { subtitle: { font_size_px: NaN } },
    { subtitle: { margin_bottom_px: null } }, { subtitle: { margin_bottom_px: -1 } },
    { subtitle: { margin_bottom_px: 1081 } }, { subtitle: { margin_bottom_px: Infinity } },
    { subtitle: { require_no_punctuation: 'true' } }, { subtitle: { require_no_punctuation: null } },
    { subtitle: { require_speech_coverage: 'true' } }, { subtitle: { require_speech_coverage: null } },
    { audio: { master_gain: null } }, { audio: { master_gain: '1' } }, { audio: { master_gain: -1 } },
    { audio: { master_gain: 8.1 } }, { audio: { bgm_gain: Infinity } }, { audio: { bgm_gain: null } },
    { audio: { require_music_decision: 'true' } }, { audio: { require_music_decision: null } },
  ])('rejects malformed explicit style or gain values %j', (sections) => {
    expect(() => parseTimelineDelivery({ ...animation, ...sections }, 'timeline.delivery')).toThrow('timeline.delivery')
  })
  it('retains speech-validation requirements while replacing obsolete portrait typography', async () => {
    const portrait = { width: 480, height: 854, fps: 24 }
    const visual = { schema_version: 1 as const, reference_width: 480, reference_height: 854,
      font_size_px: 46, outline_px: 1.25, center_y_ratio: 0.64, max_width_ratio: 0.9 }
    const path = await project({ delivery: portrait })
    const policy = await resolveDeliveryPolicy(path, { ...portrait,
      subtitle: { font_size_px: 90, require_speech_coverage: true } }, visual, true)
    expect(policy.delivery.subtitle).toEqual({ require_speech_coverage: true })
    expect(policy.delivery.subtitle_visual).toEqual(visual)
  })
  it('does not add new fields or change old timeline bytes when no override is configured', async () => {
    const delivery = await readProjectDelivery(await project({ delivery: { width: 480, height: 854, fps: 24 } }))
    expect(formatTimelineDocument({ ...appendClips([1_000_000]), delivery })).toBe(
      '{\n  "clips": [\n    {\n      "shot": 1,\n      "start_us": 0,\n      "duration_us": 1000000\n    }\n  ],\n'
      + '  "body_end": 1,\n  "delivery": {\n    "width": 480,\n    "height": 854,\n    "fps": 24\n  }\n}\n')
  })
  it('rejects only sizes that become zero at the actual ASS precision, not a subjective minimum pixel size', () => {
    expect(() => parseTimelineDelivery({ width: 480, height: 854, fps: 24,
      subtitle: { font_size_px: 0.0001 } }, 'timeline.delivery')).toThrow('换算后为 0 ASS 设计单位')
    expect(parseTimelineDelivery({ width: 480, height: 2, fps: 24,
      subtitle: { font_size_px: 0.0001 } }, 'timeline.delivery').subtitle?.font_size_px).toBe(0.0001)
  })
  it('retains explicit medium and geometry through timeline JSON round trips', () => {
    const timeline = { ...appendClips([1_000_000]), delivery: animation }
    expect(parseTimelineDocument(JSON.parse(formatTimelineDocument(timeline)), 't.json')).toEqual({ ...timeline, declaredBodyEndSeconds: 1 })
  })
  it('rejects conflicting canvas and delivery dimensions', () => {
    const timeline = JSON.parse(formatTimelineDocument({ ...appendClips([1_000_000]), delivery: animation })) as Record<string, unknown>
    expect(() => parseTimelineDocument({ ...timeline, canvas: { width: 1080, height: 1920 } }, 't.json')).toThrow('画幅冲突')
    expect(parseTimelineDocument({ ...timeline, canvas: { width: 1920, height: 1080 } }, 't.json').delivery).toEqual(animation)
  })
  it.each([null, [], {}, { width: 0, height: 2 }])('rejects malformed explicit canvas %j', (canvas) => {
    expect(() => parseTimelineDocument({ clips: [{ shot: 1, start_us: 0, duration_us: 1 }], canvas }, 't.json')).toThrow('canvas')
  })
  it('rejects an already included animation ending even with project-only medium', async () => {
    const timeline = parseTimelineDocument({ clips: [{ shot: 1, start_us: 0, duration_us: 3_000_000 }], body_end: 1 }, 't.json')
    const policy = await resolveDeliveryPolicy(await project({ visual_medium: 'animation_3d' }), timeline.delivery)
    expect(() => { assertBodyOnlyAnimation(timeline, policy) }).toThrow('仅保留正片镜头')
    expect(() => { assertBodyOnlyAnimation(timeline, deliveryPolicyFor()) }).not.toThrow()
  })
  it('rejects malformed body_end before any media work', () => {
    expect(() => parseTimelineDocument({ clips: [{ shot: 1, start_us: 0, duration_us: 1 }], body_end: null }, 't.json')).toThrow('body_end')
  })
  it('keeps absent timeline metadata absent', () => {
    const timeline = appendClips([1_000_000])
    expect(parseTimelineDocument(JSON.parse(formatTimelineDocument(timeline)), 't.json')).toEqual({ ...timeline, declaredBodyEndSeconds: 1 })
  })
  it('accepts a legacy timeline without declaring a body boundary', () => {
    const timeline = parseTimelineDocument({ clips: [{ shot: 1, start_us: 0, duration_us: 1_000_000 }] }, 't.json')
    expect(timeline).toEqual(appendClips([1_000_000]))
    expect(timeline).not.toHaveProperty('declaredBodyEndSeconds')
  })
  it.each([null, [], 'animation_3d', {}, { ...animation, visual_medium: null },
    { ...animation, visual_medium: '3D' }, { ...animation, width: 1919 },
    { ...animation, height: 0 }, { ...animation, fps: 0 }, { ...animation, fps: 241 },
    { ...animation, fps: 29.97 }, { ...animation, width: '1920' },
  ])('rejects invalid explicit timeline delivery: %j', (delivery) => {
    expect(() => parseTimelineDocument({ clips: [{ shot: 1, start_us: 0, duration_us: 1 }], delivery }, 't.json')).toThrow()
  })
  it('allows geometry metadata without a selected medium', () => {
    expect(parseTimelineDelivery(DEFAULT_DELIVERY, 'delivery')).toEqual(DEFAULT_DELIVERY)
  })
  it('snapshots project medium and delivery without changing free-text style', async () => {
    const path = await project({ visual_medium: 'animation_3d', style: 'photorealistic lighting', delivery: animation })
    expect(await readProjectDelivery(path)).toEqual(animation)
  })
  it('uses geometry defaults only for omitted fields', async () => {
    expect(await readProjectDelivery(await project({ visual_medium: 'animation_3d', delivery: { fps: 30 } })))
      .toEqual({ ...DEFAULT_DELIVERY, visual_medium: 'animation_3d', fps: 30 })
  })
  it.each([{ visual_medium: null }, { visual_medium: 'CG' }, { delivery: null }, { delivery: { width: null } }, null])(
    'rejects invalid explicit project metadata: %j', async (bible) => {
      await expect(readProjectDelivery(await project(bible))).rejects.toThrow()
    },
  )
  it('reports malformed project JSON instead of falling back', async () => {
    const path = await project()
    await writeFile(join(path, 'project_config.json'), 'broken')
    await expect(readProjectDelivery(path)).rejects.toThrow()
  })
  it('preserves legacy geometry when an existing configuration has no project bible', async () => {
    const path = await project()
    await writeFile(join(path, 'project_config.json'), JSON.stringify({ project_name: 'Legacy project' }))
    expect(await readProjectDelivery(path)).toEqual(DEFAULT_DELIVERY)
    const visual = { schema_version: 1 as const, reference_width: 480, reference_height: 854,
      font_size_px: 48, outline_px: 2, center_y_ratio: 0.74, max_width_ratio: 0.9 }
    expect(await readProjectDelivery(path, visual)).toEqual({ ...DEFAULT_DELIVERY, subtitle_visual: visual })
  })

  it('requires a deployment subtitle visual before enforcing it', async () => {
    await expect(readProjectDelivery(await project(), undefined, true)).rejects.toThrow('产品字幕视觉配置缺失')
  })
  it('reports unreadable project configuration instead of treating it as missing', async () => {
    const path = await project()
    await mkdir(join(path, 'project_config.json'))
    await expect(readProjectDelivery(path)).rejects.toThrow()
  })
})

describe('medium delivery resolution', () => {
  it('inherits an omitted watermark without changing snapshot subtitle selection or reset semantics', async () => {
    const path = await project({ delivery: { draft_style: {
      watermark: { font_size_ui: 7 }, subtitle: { font_family: 'Project font', font_size_ui: 18 },
    } } })
    expect((await resolveDeliveryPolicy(path, { ...animation, draft_style: {
      subtitle: { font_size_ui: 11 },
    } })).delivery.draft_style).toEqual({ watermark: { font_size_ui: 7 }, subtitle: { font_size_ui: 11 } })
    expect((await resolveDeliveryPolicy(path, { ...animation, draft_style: {} })).delivery.draft_style).toEqual({})
    expect((await resolveDeliveryPolicy(path, { ...animation, draft_style: { watermark: {} } })).delivery.draft_style)
      .toEqual({ watermark: {} })
    for (const size of [6, 8]) {
      expect((await resolveDeliveryPolicy(path, { ...animation, draft_style: {
        watermark: { font_size_ui: size },
      } })).delivery.draft_style).toEqual({ watermark: { font_size_ui: size } })
    }
  })
  it('inherits missing sections independently without merging fields into a saved section', async () => {
    const path = await project({ visual_medium: 'animation_3d', delivery: {
      subtitle: { font_family: 'Changed font', font_size_px: 80, require_no_punctuation: true },
      audio: { master_gain: 0, bgm_gain: 0.5 } } })
    const savedSubtitle = { font_size_px: 30, require_no_punctuation: false }
    expect((await resolveDeliveryPolicy(path, { ...animation, subtitle: savedSubtitle })).delivery)
      .toEqual({ ...animation, subtitle: savedSubtitle, audio: { master_gain: 0, bgm_gain: 0.5 } })
    expect((await resolveDeliveryPolicy(path, { ...animation, audio: {} })).delivery)
      .toEqual({ ...animation, audio: {}, subtitle: { font_family: 'Changed font', font_size_px: 80, require_no_punctuation: true } })
    expect((await resolveDeliveryPolicy(path, { ...animation, subtitle: {}, audio: {} })).delivery)
      .toEqual({ ...animation, subtitle: {}, audio: {} })
  })
  it('validates current explicit sections even when a saved section takes precedence', async () => {
    const path = await project({ delivery: { audio: null } })
    await expect(resolveDeliveryPolicy(path, { ...animation, audio: { master_gain: 1 } })).rejects.toThrow('.audio')
  })
  it('checks inherited output margins against the saved frame, not only the newer project frame', async () => {
    const path = await project({ delivery: { height: 2560, subtitle: { margin_bottom_px: 1500 } } })
    await expect(resolveDeliveryPolicy(path, animation)).rejects.toThrow('margin_bottom_px')
  })
  it('validates the precision of a project font size against the saved output geometry before rendering', async () => {
    const path = await project({ delivery: { width: 480, height: 2, fps: 24, subtitle: { font_size_px: 0.0001 } } })
    expect((await readProjectDelivery(path)).subtitle?.font_size_px).toBe(0.0001)
    await expect(resolveDeliveryPolicy(path, { width: 480, height: 854, fps: 24 })).rejects.toThrow('换算后为 0 ASS 设计单位')
  })
  it('warns and preserves legacy treatment when neither document selects a medium', async () => {
    const policy = await resolveDeliveryPolicy(await project({ style: '3D动画', aspect_ratio: '16:9' }))
    expect(policy).toMatchObject({ endingSeconds: 2, addWatermark: true, delivery: DEFAULT_DELIVERY })
    expect(policy.warnings[0]).toContain('未设置 visual_medium')
  })
  it('keeps a 2D style as free text and does not silently select 3D treatment', async () => {
    const policy = await resolveDeliveryPolicy(await project({ style: '二维国漫', aspect_ratio: '16:9' }))
    expect(policy).toMatchObject({ endingSeconds: 2, addWatermark: true, delivery: DEFAULT_DELIVERY })
    expect(policy.warnings).toHaveLength(1)
  })
  it('accepts an explicit project medium for an old timeline without guessing its geometry', async () => {
    const policy = await resolveDeliveryPolicy(await project({ visual_medium: 'animation_3d', delivery: animation }))
    expect(policy).toMatchObject({ endingSeconds: 0, addWatermark: false,
      delivery: { ...DEFAULT_DELIVERY, visual_medium: 'animation_3d' } })
    expect(policy.warnings).toEqual([])
  })
  it('accepts a standalone snapshot without project configuration', async () => {
    expect(await resolveDeliveryPolicy(await project(), animation)).toEqual(deliveryPolicyFor(animation))
  })
  it('uses snapshot geometry rather than newer project geometry', async () => {
    const path = await project({ visual_medium: 'animation_3d', delivery: { width: 1280, height: 720, fps: 24 } })
    expect((await resolveDeliveryPolicy(path, animation)).delivery).toEqual(animation)
  })
  it('requires prepare again when explicit media disagree', async () => {
    const path = await project({ visual_medium: 'photorealistic' })
    await expect(resolveDeliveryPolicy(path, animation)).rejects.toThrow('请重跑 prepare')
  })
  it('does not hide invalid project metadata behind a valid snapshot', async () => {
    await expect(resolveDeliveryPolicy(await project({ visual_medium: null }), animation)).rejects.toThrow('visual_medium')
  })
  it('removes both the ASS style and event for animation while retaining dialogue', () => {
    const ass = buildAssDocument([{ index: 1, startSeconds: 0, endSeconds: 1, text: '台词' }], fonts, deliveryPolicyFor(animation))
    expect(ass).not.toContain('Watermark')
    expect(ass).not.toContain('内容由AI生成')
    expect(ass).toContain('台词')
    expect(ass).toContain('PlayResX: 1920\nPlayResY: 1080')
  })
  it('preserves the legacy ASS output for an explicit photorealistic medium', () => {
    expect(buildAssDocument([], fonts, deliveryPolicyFor({ ...DEFAULT_DELIVERY, visual_medium: 'photorealistic' })))
      .toBe(buildAssDocument([], fonts))
  })
  it('mixes only master and BGM when no ending is selected', () => {
    const graph = audioMixFilter({ bodyEndSeconds: 10, totalSeconds: 10, endingSeconds: 0, masterVolume: 1.45, bgmVolume: 0.24 })
    expect(graph).toContain('[a0][a1]amix=inputs=2')
    expect(graph).not.toContain('[3:a]')
    expect(graph).not.toContain('adelay')
    expect(graph).toContain('atrim=0:10.000000,alimiter')
  })
  it('carries snapshot canvas and rate into scale and burn filters', () => {
    expect(deliveryScaleFilter('yuv420p', animation)).toContain('crop=1920:1080,fps=30,tpad=stop_mode=clone:stop=1')
    expect(subtitleBurnFilter('display.ass', 'fonts', animation)).toContain('scale=3840:2160')
    expect(subtitleBurnFilter('display.ass', 'fonts', animation).endsWith('fps=30')).toBe(true)
  })
})
