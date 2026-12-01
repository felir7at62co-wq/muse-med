/** Private input is read only when the offline runner deliberately selects a case. */
import { createHash } from 'node:crypto'
import { copyFile, mkdtemp, readFile, readdir, rm, writeFile, cp } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished } from 'vitest'
import type { NativeVideoPreview } from '../../packages/jubian/jubian-api/src/native.ts'
import { buildSubjectSelection, verifySubjectSelection } from '../../packages/jubian/jubian-api/src/selection.ts'
import { reviewAssetReferences } from '../../packages/jubian/tool-jubian/src/asset-reference-review.ts'
import { reviewSpeechCoverage, type SpeechCoverageReport } from '../../packages/drama/tool-episode-render/src/speech-coverage.ts'
import { parseSrtDocument } from '../../packages/drama/tool-episode-render/src/subtitles.ts'
import { readTimeline } from '../../packages/drama/tool-episode-render/src/timeline.ts'

const privateCase = it.runIf(Boolean(process.env.MUSE_ACCEPTANCE_INPUT && process.env.MUSE_ACCEPTANCE_RESULT))
const input = () => String(process.env.MUSE_ACCEPTANCE_INPUT)
const metrics = async (data: object) => { await writeFile(String(process.env.MUSE_ACCEPTANCE_RESULT), JSON.stringify(data)) }
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex')

interface SelectionCall {
  seq: number
  args: { storyboard_id: number; script_id: number; selections: { material_key: string; asset_id: number }[] }
}

for (const scriptId of [7359, 6943]) {
  privateCase(`replays archived selection for ${scriptId}`, async () => {
    const calls = JSON.parse(await readFile(input(), 'utf8')) as SelectionCall[]
    expect(calls.length).toBeGreaterThan(0)
    let verified = 0
    for (const { args } of calls) {
      expect(args.script_id).toBe(scriptId)
      expect(args.selections.length).toBeGreaterThan(0)
      // The archived errors contain no raw HTTP response. Reconstruct only the incomplete-channel condition.
      const rows = args.selections.map(({ material_key: key, asset_id: id }) => ({
        id, assetId: id, scriptId, hsAssetId: 'replay-' + key, assetUrl: 'https://example.invalid/' + String(id) + '.png',
        hsAssetStatus: 'Active', isUsed: 1, extAssetId: 'partial-' + String(id),
      }))
      const prompt = args.selections.map(row => `@[${row.material_key}](${row.material_key})`).join(' ')
      const plan = buildSubjectSelection({
        storyboard: { id: args.storyboard_id, scriptId, isGenerate: 1,
          storyboardMaterialList: [], modelConfig: JSON.stringify({ prompt }) },
        selections: args.selections, subjectRows: rows,
        parentAssets: rows.map(row => ({ id: row.assetId, scriptId, assetUrl: row.assetUrl, delFlag: 0 })),
      })
      expect(verifySubjectSelection(plan.payload, plan.after).matches).toBe(true)
      const materials = plan.payload.storyboardMaterialList as Record<string, unknown>[]
      expect(materials.map(item => Number(item.materialAssetId))).toEqual(args.selections.map(item => item.asset_id))
      expect(materials.some(item => 'extAssetId' in item || 'extGroupId' in item)).toBe(false)
      verified++
    }
    await metrics({ archived_requests: calls.length, verified_local_put_plans: verified, real_puts: 0,
      transport: 'reconstructed partial channel row; retained original project, storyboard and selected identities' })
  })
}

privateCase('replays frozen cards for 7241', async () => {
  const root = input(), tasks = join(root, 'video_tasks'), bytes = await readFile(join(root, 'assets_manifest.json'))
  const manifest = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, '')) as { script_id: number; items: unknown[] }
  expect(manifest.script_id).toBe(7241)
  const files = (await readdir(tasks)).filter(file => file.endsWith('.storyboard-native.prepared.json')).sort()
  expect(files).toHaveLength(19)
  const rows = []
  // The fourth argument became part of the frozen-card review contract in the asset repair.
  type FrozenCard = Pick<NativeVideoPreview, 'scriptId' | 'storyboardId' | 'assetSummary'> & {
    payload: { episodeCount: number; modelConfig: string }
  }
  type Review = (root: string, text: string, episode: () => number, card: FrozenCard) => ReturnType<typeof reviewAssetReferences>
  const review: Review = reviewAssetReferences
  for (const file of files) {
    const raw = await readFile(join(tasks, file))
    const card = JSON.parse(raw.toString('utf8')) as FrozenCard
    const { prompt } = JSON.parse(card.payload.modelConfig) as { prompt: string }
    const episode = card.payload.episodeCount
    expect(card.scriptId).toBe(7241)
    expect(Array.isArray(card.assetSummary.orderedAssets)).toBe(true)
    expect(episode).toBeGreaterThan(0)
    const current = await review(root, prompt, () => episode, card)
    rows.push({ id: card.storyboardId, episode, input_sha256: sha(raw),
      status: current.status, off_episode: current.off_episode.length, unmentioned: current.unmentioned.length })
  }
  await metrics({ manifest_sha256: sha(bytes), manifest_items: manifest.items.length, cards: rows, real_puts: 0 })
  expect(rows.every(row => row.off_episode === 0 && ['ok', 'review'].includes(row.status))).toBe(true)
})

privateCase('replays archived EP34 subtitle timing', async () => {
  const project = await mkdtemp(join(tmpdir(), 'ep34-replay-'))
  onTestFinished(async () => { await rm(project, { recursive: true, force: true }) })
  for (const name of ['source.mp4', 'mapping.json', 'timeline.json', 'delivery-archive.srt']) {
    await copyFile(join(input(), name), join(project, name))
  }
  await cp(join(input(), 'transcript'), join(project, 'transcript'), { recursive: true })
  const timeline = await readTimeline(join(project, 'timeline.json'))
  const options = { project, timeline, sources: new Map([[1, join(project, 'source.mp4')]]), transcriptsPath: join(project, 'mapping.json') }
  const srt = join(project, 'delivery-archive.srt')
  const report = await reviewSpeechCoverage({ ...options, subtitleSrt: srt })
  const cues = parseSrtDocument(await readFile(srt, 'utf8'), srt)
  const affected = report.findings.filter(item => item.kind === 'timing_mismatch')
  expect(report.evidence_complete).toBe(true)
  expect(affected.length).toBeGreaterThan(0)
  const filename = 'episode-review-status'
  type Repair = (cues: ReturnType<typeof parseSrtDocument>, report: SpeechCoverageReport, findings: SpeechCoverageReport['findings']) => string | undefined
  const { localTimingCorrection } = await import(`../../packages/drama/tool-episode-render/src/${filename}.ts`) as { localTimingCorrection: Repair }
  const repaired = localTimingCorrection(cues, report, report.findings)
  expect(repaired).toEqual(expect.any(String))
  const candidate = join(project, 'local.srt')
  await writeFile(candidate, String(repaired))
  const after = await reviewSpeechCoverage({ ...options, subtitleSrt: candidate })
  expect(after.evidence_complete).toBe(true)
  expect(after.sources).toEqual(report.sources)
  const remaining = after.findings.filter(item => item.kind === 'timing_mismatch')
  expect(remaining.length).toBeLessThan(affected.length)
  const artifacts = process.env.MUSE_ACCEPTANCE_ARTIFACT_DIR
  if (artifacts === undefined) throw Error('private output directory missing')
  await copyFile(candidate, join(artifacts, 'EP34-candidate.srt'))
  await metrics({ artifact: 'EP34-candidate.srt', source_sha256: report.sources[0]?.sha256, original_srt_sha256: report.subtitle_sha256,
    candidate_srt_sha256: after.subtitle_sha256, timing_before: affected.length, timing_after: remaining.length,
    unresolved: after.findings.length, final_delivery_written: false })
})
