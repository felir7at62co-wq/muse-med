import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { Config, inject, name } from '../src/index.ts'
import type { DramaShotReport, MatchedPayload } from '../src/types.ts'
import { actionShot, assetRow, cleanup, dramaShot, manifestDocument, mount, scriptOf, speakingShot, tempDir } from './harness.ts'

const temporary: string[] = []

afterEach(async () => {
  for (const dir of temporary.splice(0)) await cleanup(dir)
})

/** One temporary project carrying a script, its manifest, and the episode text. */
async function project(options: { script?: string; assets?: Record<string, unknown>[]; episodeText?: string } = {}):
Promise<{ root: string; scriptPath: string; manifestPath: string }> {
  const root = await tempDir()
  temporary.push(root)
  await mkdir(join(root, 'episodes'), { recursive: true })
  const scriptPath = join(root, 'source-01.txt')
  const manifestPath = join(root, 'assets_manifest.json')
  await writeFile(scriptPath, options.script ?? scriptOf(
    speakingShot(1, '苏晚：@[苏晚](lead) 站住', ['核心场景：后厨', '关键道具：奶瓶', '出镜人物：苏晚']),
    actionShot(2, ['核心场景：后厨']),
  ), 'utf8')
  await writeFile(manifestPath, JSON.stringify(options.assets === undefined
    ? manifestDocument(assetRow('苏晚', '角色', { jubian_asset_id: '70001' }),
      assetRow('后厨', '场景', { jubian_asset_id: '70002' }),
      assetRow('奶瓶', '道具', { jubian_asset_id: '70003' }))
    : { assets: options.assets }), 'utf8')
  await writeFile(join(root, 'episodes', '01.txt'), options.episodeText ?? '第一集正文', 'utf8')
  return { root, scriptPath, manifestPath }
}

/** Run one call and assert its value satisfies the tool's own output schema. */
async function run(args: Record<string, unknown>): Promise<DramaShotReport> {
  const tool = dramaShot()
  const value = await tool.execute(args)
  const violations = validateJsonSchemaValue(tool.output.schema, value, '')
  expect(violations).toEqual([])
  return value as DramaShotReport
}

describe('registration', () => {
  it('declares its identity and the registry it needs', () => {
    expect(name).toBe('tool-shot-script')
    expect(inject).toEqual(['tools'])
  })

  it('registers exactly the drama_shot tool with the rules the model must know', () => {
    const tool = dramaShot()
    expect(tool.name).toBe('drama_shot')
    for (const phrase of ['7 有效字/秒', '36 字建议', '发声类型：action', '动作复杂度', '台词：无',
      '出镜人物：无', '画外', 'official=true', 'max_submit_seconds', 'delivery.max_effective_chars_per_shot']) {
      expect(tool.description).toContain(phrase)
    }
  })

  it('scopes the placeholder rules to the script so a checklist quoting them is not a violation', () => {
    const description = dramaShot().description
    expect(description).toContain('只在一个镜头块的字段里读到')
    expect(description).toContain('本说明、技能正文与检查清单里出现这些字样不算脚本违规')
  })

  it('exposes the method enum and the four path arguments', () => {
    const parameters = dramaShot().parameters as {
      properties: Record<string, { enum?: string[]; description?: string }>
      required: string[]
    }
    expect(Object.keys(parameters.properties).sort()).toEqual(['assets', 'episode', 'max_submit_seconds', 'method', 'project', 'script'])
    expect(parameters.properties.method?.enum).toEqual(['validate', 'preview', 'compile'])
    expect(parameters.properties.max_submit_seconds?.description).toContain('同场连续镜头尽量接近上限，含1秒收束，保留明确切点，不为凑时长拖戏。')
    expect(parameters.required.sort()).toEqual(['method', 'script'])
  })

  it('renders the canonical value as pretty JSON', () => {
    const blocks = dramaShot().output.render({}, { ok: true }) as { type: string; text: string }[]
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.type).toBe('text')
    expect(blocks[0]?.text).toBe('{\n  "ok": true\n}')
  })

  it('defaults the silent-shot budget to two seconds and rejects anything outside 1–4', () => {
    expect(Config({})).toMatchObject({ actionShotSeconds: 2 })
    expect(Config({ actionShotSeconds: 4 })).toMatchObject({ actionShotSeconds: 4 })
    expect(() => Config({ actionShotSeconds: 0 })).toThrow()
    expect(() => Config({ actionShotSeconds: 5 })).toThrow()
    expect(() => Config({ actionShotSeconds: 2.5 })).toThrow()
  })

  it('refuses arguments the schema does not allow', async () => {
    await expect(dramaShot().execute({ method: 'bogus', script: 'x' })).rejects.toThrow()
    await expect(dramaShot().execute({ method: 'validate' })).rejects.toThrow()
  })
})

describe('validate', () => {
  it('reports every shot without touching the manifest or the filesystem', async () => {
    const files = await project()
    const report = await run({ method: 'validate', script: files.scriptPath })
    expect(report).toMatchObject({
      method: 'validate',
      ok: true,
      assets_manifest: '',
      assets_checked: false,
      packages: [],
      failures: [],
      warnings: [],
      written: [],
      summary: { shots: 2, packages: 0, content_seconds: 0, failures: 0, warnings: 0 },
    })
    expect(report.shots.map(shot => shot.shot)).toEqual([1, 2])
    expect(report.shots[0]).toMatchObject({
      voice_type: 'dialogue',
      speaker: '苏晚',
      effective_chars: 8,
      duration_seconds: 2,
      duration_source: 'speech',
      scene: '',
      bindings: [],
    })
    expect(report.shots[1]).toMatchObject({ voice_type: 'action', duration_seconds: 2, duration_source: 'default' })
  })

  it('judges asset binding when the manifest is supplied', async () => {
    const files = await project()
    const report = await run({ method: 'validate', script: files.scriptPath, assets: files.manifestPath })
    expect(report.assets_checked).toBe(true)
    expect(report.assets_manifest).toBe(files.manifestPath)
    expect(report.shots[0]?.bindings.map(binding => binding.name)).toEqual(['苏晚', '后厨', '奶瓶'])
    expect(report.shots[0]?.scene).toBe('后厨')
  })

  it('separates hard failures from warnings', async () => {
    const files = await project({
      script: scriptOf(speakingShot(1, '苏晚：'), speakingShot(2, `苏晚：${'字'.repeat(16)}`, ['核心场景：后厨'])),
      assets: [assetRow('苏晚', '角色'), assetRow('后厨', '场景')],
    })
    const report = await run({ method: 'validate', script: files.scriptPath, assets: files.manifestPath })
    expect(report.ok).toBe(false)
    expect(report.failures.map(issue => issue.code)).toEqual(['empty_dialogue_line'])
    expect(report.warnings.map(issue => issue.code)).toEqual(['speech_above_writing_threshold'])
    expect(report.summary).toMatchObject({ failures: 1, warnings: 1 })
  })

  it('reads a script that starts with a byte-order mark', async () => {
    const files = await project({ script: `\ufeff${scriptOf(speakingShot(1, '苏晚：站住', ['核心场景：后厨']))}` })
    const report = await run({ method: 'validate', script: files.scriptPath })
    expect(report.ok).toBe(true)
    expect(report.shots[0]?.line).toBe(2)
  })

  it('fails when the script does not exist', async () => {
    const files = await project()
    await expect(run({ method: 'validate', script: join(files.root, 'nope.txt') })).rejects.toThrow()
  })
})

describe('preview', () => {
  it('plans the packages without writing anything', async () => {
    // Five seconds of content: comfortably above the three-second content floor the
    // provider's four-second request minimum leaves under the hold.
    const files = await project({ script: scriptOf(
      speakingShot(1, '苏晚：@[苏晚](lead) 站住', ['核心场景：后厨', '关键道具：奶瓶', '出镜人物：苏晚']),
      actionShot(2, ['核心场景：后厨', '动作复杂度：复杂']),
    ) })
    const report = await run({ max_submit_seconds: 15, method: 'preview', script: files.scriptPath, assets: files.manifestPath })
    expect(report.method).toBe('preview')
    expect(report.ok).toBe(true)
    expect(report.written).toEqual([])
    expect(report.packages).toHaveLength(1)
    expect(report.packages[0]).toMatchObject({
      index: 1,
      shots: [1, 2],
      content_seconds: 6,
      content_duration_ms: 6000,
      submit_seconds: 7,
      natural_hold_seconds: 1,
      material_keys: ['lead', 'asset_70002', 'asset_70003'],
      material_names: ['苏晚', '后厨', '奶瓶'],
    })
    expect(report.packages[0]?.hold_instruction).toContain('不新增台词')
    expect(report.summary).toMatchObject({ packages: 1, content_seconds: 6 })
  })

  it('plans the provider floor request without a failure', async () => {
    // Three seconds of content plus the hold is the four-second request the provider
    // accepts at its lowest, so the run must plan it rather than refuse it.
    const files = await project({ script: scriptOf(actionShot(1, ['核心场景：后厨'])) })
    const tool = mount({ actionShotSeconds: 3 })[0]
    const report = await tool?.execute({ max_submit_seconds: 15, method: 'preview',
      script: files.scriptPath, assets: files.manifestPath }) as DramaShotReport
    expect(report.ok).toBe(true)
    expect(report.failures).toEqual([])
    expect(report.packages).toHaveLength(1)
    expect(report.packages[0]).toMatchObject({ content_seconds: 3, content_duration_ms: 3000, submit_seconds: 4 })
  })

  it('hints at a package below the provider request floor without refusing the run', async () => {
    // One one-second shot in its own scene cannot be merged anywhere: the tool still
    // plans it and warns that its two-second request is below the provider's floor.
    const files = await project({ script: scriptOf(speakingShot(1, '苏晚：站住', ['核心场景：后厨'])) })
    const report = await run({ max_submit_seconds: 15, method: 'preview', script: files.scriptPath, assets: files.manifestPath })
    expect(report.ok).toBe(true)
    expect(report.failures).toEqual([])
    expect(report.warnings.map(issue => issue.code)).toEqual(['package_below_minimum'])
    expect(report.warnings[0]?.message).toContain('镜头1')
    expect(report.warnings[0]?.message).toContain('4秒请求下限')
    expect(report.packages[0]).toMatchObject({ content_seconds: 1, submit_seconds: 4, natural_hold_seconds: 3 })
    expect(report.summary).toMatchObject({ packages: 1, warnings: 1, failures: 0 })
  })

  it('requires the asset manifest', async () => {
    const files = await project()
    await expect(run({ max_submit_seconds: 15, method: 'preview', script: files.scriptPath }))
      .rejects.toThrow('drama_shot preview 需要 assets')
  })

  it('returns no packaging plan while a hard failure stands', async () => {
    const files = await project({ script: scriptOf(actionShot(1, ['出镜人物：无'])) })
    const report = await run({ max_submit_seconds: 15, method: 'preview', script: files.scriptPath, assets: files.manifestPath })
    expect(report.ok).toBe(false)
    expect(report.packages).toEqual([])
  })
})

describe('creative guidance and explicit provider budget', () => {
  it('compiles a long slow narration shot with actionable warnings and unchanged speech', async () => {
    const spoken = '字'.repeat(40) + '等我3秒'
    const script = scriptOf(speakingShot(1, `苏晚：${spoken}`, ['发声类型：心声', '时长：20秒', '核心场景：后厨']))
      .replace('真人短剧写实风格\n', '').replace('无噪点，无跳帧，五官稳定不变形', '')
    const files = await project({ script })
    const report = await run({ method: 'compile', script: files.scriptPath, assets: files.manifestPath,
      project: files.root, episode: 1, max_submit_seconds: 30 })
    expect(report.ok).toBe(true)
    expect(report.shots[0]).toMatchObject({ duration_seconds: 20, duration_source: 'declared',
      voice_type: 'vo', speaker: '苏晚', text: spoken })
    expect(report.packages[0]).toMatchObject({ content_seconds: 20, submit_seconds: 21 })
    expect(report.warnings.map(issue => issue.code)).toEqual(expect.arrayContaining([
      'narration_marker', 'speech_too_long', 'legacy_duration_mismatch', 'missing_style_line',
      'missing_negative_prompt', 'seconds_in_shot_body',
    ]))
    const matched = JSON.parse(await readFile(join(files.root, 'matches', '01.matched.json'), 'utf8')) as MatchedPayload
    expect(matched.shots[0]).toMatchObject({ text: spoken, speaker: '苏晚', voice_type: 'vo', duration: 20 })
    expect(matched.shots[0]?.visual).not.toContain('真人短剧写实风格')
  })

  it('requires an explicit provider budget and rejects an oversized indivisible shot', async () => {
    const files = await project({ script: scriptOf(actionShot(1, ['时长：20秒', '核心场景：后厨'])) })
    const args = { method: 'preview', script: files.scriptPath, assets: files.manifestPath }
    await expect(run(args)).rejects.toThrow(/max_submit_seconds.*请核实当前模型可用的单包提交上限.*同场连续镜头尽量接近上限/u)
    const report = await run({ ...args, max_submit_seconds: 15 })
    expect(report.ok).toBe(false)
    expect(report.failures.map(issue => issue.code)).toContain('shot_exceeds_package_budget')
    expect(report.packages).toEqual([])
  })
})

describe('compile', () => {
  it('keeps two characters mapped to their own images without exporting their costume descriptions', async () => {
    const script = speakingShot(1, '苏晚：你衣领歪了。', ['核心场景：后厨', '出镜人物：苏晚、林晚',
      '【林晚】-位置：【场景图视角后厨右侧靠近柜门处】；',
      '身体状态：【非孕期；青年；白色衬衫；长发】；',
      '动作状态：【右手整理衣领】；',
      '素材映射：@[林晚](guest) @[苏晚](lead)'])
      .replace('非孕期；青年；家常装', '非孕期；青年；蓝色外套；短发')
    const files = await project({ script, assets: [
      assetRow('苏晚', '角色', { jubian_asset_id: '70001', state_or_costume: '非孕期；青年；蓝色外套；短发' }),
      assetRow('林晚', '角色', { jubian_asset_id: '70005', state_or_costume: '非孕期；青年；白色衬衫；长发' }),
      assetRow('后厨', '场景', { jubian_asset_id: '70002' }),
    ] })
    for (const method of ['preview', 'compile']) {
      const report = await run({ method, script: files.scriptPath, assets: files.manifestPath,
        project: files.root, episode: 1, max_submit_seconds: 15 })
      expect(report.ok).toBe(true)
      expect(report.packages[0]).toMatchObject({
        material_names: ['苏晚', '林晚', '后厨'],
        material_keys: ['guest', 'lead', 'asset_70002'],
      })
      const prompt = report.packages[0]?.prompt ?? ''
      for (const metadata of ['身体状态', '蓝色外套', '白色衬衫', '短发', '长发']) {
        expect(prompt).not.toContain(metadata)
      }
      expect(prompt).toContain('素材映射：@[林晚](guest) @[苏晚](lead)')
      expect(prompt).toContain('台词：苏晚：你衣领歪了。')
      expect(prompt).toContain('动作状态：【右手整理衣领】；')
    }
    expect(await readFile(files.scriptPath, 'utf8')).toBe(script)
    expect(await readFile(join(files.root, 'prompts', '01.txt'), 'utf8')).toBe(script)
  })


  it('includes visually bound animals and props without authored material markers', async () => {
    const script = actionShot(1, ['出镜人物：赵大刚', '核心场景：后厨', '关键道具：奶瓶',
      '四层朝向链：【目光落在小鸡身上，小鸡啄米】；', '动作复杂度：较复杂',
      '素材映射：@[赵大刚](human) @[后厨](scene)']).replaceAll('苏晚', '赵大刚')
    expect(script).not.toContain('@[黄色雏鸡]')
    const files = await project({ script, assets: [
      assetRow('赵大刚', '角色', { jubian_asset_id: '71001' }),
      assetRow('黄色雏鸡', '角色', { jubian_asset_id: '71002', subject_kind: 'animal',
        aliases: ['小鸡'], state_or_costume: '黄色绒毛' }),
      assetRow('后厨', '场景', { jubian_asset_id: '71003' }),
      assetRow('奶瓶', '道具', { jubian_asset_id: '71004' }),
    ] })
    const report = await run({ max_submit_seconds: 15, method: 'compile', script: files.scriptPath,
      assets: files.manifestPath, project: files.root, episode: 1 })
    expect(report.ok).toBe(true)
    expect(report.packages[0]).toMatchObject({
      material_keys: ['human', 'scene', 'asset_71002', 'asset_71004'],
      material_names: ['赵大刚', '黄色雏鸡', '后厨', '奶瓶'],
    })
    expect(report.packages[0]?.prompt).toContain('@[黄色雏鸡](asset_71002)')
    const matched = JSON.parse(await readFile(join(files.root, 'matches', '01.matched.json'), 'utf8')) as MatchedPayload
    expect(matched.shots[0]?.visual).toContain('目光落在小鸡身上，小鸡啄米')
    expect(matched.shots[0]?.visual).not.toContain('身体状态')
    expect(matched.shots[0]?.visual).toContain('@[奶瓶](asset_71004)')
    expect(matched.video_tasks[0]).toMatchObject({
      material_keys: ['human', 'scene', 'asset_71002', 'asset_71004'],
    })
    expect(matched.video_tasks[0]?.prompt).not.toContain('身体状态')
    expect(matched.video_tasks[0]?.prompt).not.toContain('家常装')
    expect(await readFile(join(files.root, 'prompts', '01.txt'), 'utf8')).toBe(script)
  })

  it('writes the matched JSON and the episode package', async () => {
    // Same five-second fixture as the preview test: a package below the floor
    // fails the run, so nothing is written.
    const files = await project({ script: scriptOf(
      speakingShot(1, '苏晚：@[苏晚](lead) 站住', ['核心场景：后厨', '关键道具：奶瓶', '出镜人物：苏晚']),
      actionShot(2, ['核心场景：后厨', '动作复杂度：复杂']),
    ) })
    const report = await run({ max_submit_seconds: 15, method: 'compile', script: files.scriptPath, assets: files.manifestPath,
      project: files.root, episode: 1 })
    expect(report.ok).toBe(true)
    expect(report.packages).toHaveLength(1)
    expect(report.written).toEqual([
      join(files.root, 'prompts', '01.txt'),
      join(files.root, 'matches', '01.matched.json'),
      join(files.root, 'episode_packages', '01', 'package.json'),
      join(files.root, 'episode_packages', '01', 'shot_script.txt'),
      join(files.root, 'episode_packages', '01', 'matched.json'),
      join(files.root, 'episode_packages', '01', 'episode.txt'),
    ])
    const matched = JSON.parse(await readFile(join(files.root, 'matches', '01.matched.json'), 'utf8')) as
      { episode: string; video_tasks: { content_duration: number }[] }
    expect(matched.episode).toBe('01')
    expect(matched.video_tasks[0]?.content_duration).toBe(6)
    expect(await readFile(join(files.root, 'prompts', '01.txt'), 'utf8')).toContain('真人短剧写实风格')
  })

  it('writes nothing at all while a hard failure stands', async () => {
    const files = await project({ script: scriptOf(actionShot(1, ['出镜人物：无'])) })
    const report = await run({ max_submit_seconds: 15, method: 'compile', script: files.scriptPath, assets: files.manifestPath,
      project: files.root, episode: 1 })
    expect(report.ok).toBe(false)
    expect(report.written).toEqual([])
    expect(report.packages).toEqual([])
  })

  it('requires the project and the episode number', async () => {
    const files = await project()
    await expect(run({ max_submit_seconds: 15, method: 'compile', script: files.scriptPath, assets: files.manifestPath }))
      .rejects.toThrow('需要 project 与 episode')
    await expect(run({ max_submit_seconds: 15, method: 'compile', script: files.scriptPath, assets: files.manifestPath,
      project: files.root, episode: 0 })).rejects.toThrow('必须是正整数集号')
    await expect(run({ max_submit_seconds: 15, method: 'compile', script: files.scriptPath, assets: files.manifestPath,
      project: files.root, episode: -3 })).rejects.toThrow('必须是正整数集号')
    // The parameter schema owns integrality, so a fractional episode never reaches the compiler.
    await expect(run({ max_submit_seconds: 15, method: 'compile', script: files.scriptPath, assets: files.manifestPath,
      project: files.root, episode: 1.5 })).rejects.toThrow()
  })

  it('refuses a manifest that is not JSON', async () => {
    const files = await project()
    const broken = join(files.root, 'broken.json')
    await writeFile(broken, '{ not json', 'utf8')
    await expect(run({ max_submit_seconds: 15, method: 'preview', script: files.scriptPath, assets: broken }))
      .rejects.toThrow('资产清单不是合法 JSON')
  })

  it('refuses a manifest without an assets array', async () => {
    const files = await project()
    const wrong = join(files.root, 'wrong.json')
    await writeFile(wrong, JSON.stringify({ rows: [] }), 'utf8')
    await expect(run({ max_submit_seconds: 15, method: 'preview', script: files.scriptPath, assets: wrong }))
      .rejects.toThrow('缺少 assets 数组')
  })

  it('cannot answer ok for a manifest whose asset type the binder cannot match', async () => {
    // `role` is not a spelling the binder matches, and nothing downstream reports
    // a character that was never bound: this manifest answered `ok: true, 0
    // failures` with the shot bound to its scene alone. Refusing the whole read
    // instead would hide every other finding, so the row is reported and the run
    // reports `ok: false` with the repair.
    const files = await project({ assets: [assetRow('苏晚', 'role'), assetRow('后厨', '场景')] })
    const report = await run({ method: 'validate', script: files.scriptPath, assets: files.manifestPath })

    // The character asset the type skipped is exactly what `ok` may not survive.
    expect(report.shots[0]?.characters_field).toBe('苏晚')
    expect(report.shots[0]?.bindings.map(binding => binding.name)).not.toContain('苏晚')
    expect(report.ok).toBe(false)
    expect(report.failures[0]?.code).toBe('asset_type_unusable')
    expect(report.failures.map(issue => issue.code)).toContain('asset_type_unusable')
    expect(report.failures[0]?.message).toContain('第 1 条资产（苏晚）的 type="role"')
    expect(report.failures[0]?.message).toContain('只接受 角色、character、动物、animal、场景、scene、道具、prop')
    // The skipped character also leaves the shot with no version of 苏晚 to bind,
    // which is its own failure; both are counted, so the run cannot read as clean.
    expect(report.summary.failures).toBe(report.failures.length)
    expect(report.summary.failures).toBeGreaterThan(0)
    // The readable rows still took part: the scene bound, and the script's own
    // findings were still judged.
    expect(report.shots[0]?.bindings.map(binding => binding.name)).toEqual(['后厨'])
    expect(report.assets_checked).toBe(true)
  })

  it('writes nothing while a manifest type the binder cannot match stands', async () => {
    const files = await project({ assets: [assetRow('苏晚', 'role'), assetRow('后厨', '场景')] })
    const report = await run({ max_submit_seconds: 15, method: 'compile', script: files.scriptPath,
      assets: files.manifestPath, project: files.root, episode: 1 })

    expect(report.ok).toBe(false)
    expect(report.written).toEqual([])
    expect(report.packages).toEqual([])
  })

  it('validates the same script when the manifest spells that type legally', async () => {
    const files = await project({ assets: [assetRow('苏晚', '角色'), assetRow('后厨', '场景')] })
    const report = await run({ method: 'validate', script: files.scriptPath, assets: files.manifestPath })

    expect(report.ok).toBe(true)
    expect(report.shots[0]?.characters_field).toBe('苏晚')
    expect(report.shots[0]?.bindings.map(binding => binding.name)).toContain('苏晚')
  })

  it('takes the silent-shot budget from the plugin config', async () => {
    const files = await project({ script: scriptOf(actionShot(1, ['核心场景：后厨'])),
      assets: [assetRow('苏晚', '角色'), assetRow('后厨', '场景')] })
    const tool = mount({ actionShotSeconds: 3 })[0]
    const report = await tool?.execute({ method: 'validate', script: files.scriptPath }) as DramaShotReport
    expect(report.shots[0]).toMatchObject({ duration_seconds: 3, duration_source: 'default' })
  })
})
