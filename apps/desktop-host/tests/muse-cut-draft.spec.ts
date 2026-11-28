/** A 剪映 draft from the saved cut of the edit card: the request that is written, and what is read back from the generator. */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { expect, it, onTestFinished, vi } from 'vitest'
import { generateCutDraft, projectOfCutFile, type Config } from '../src/jianying-draft.ts'
import { cutDraftRequest } from '../src/muse-cut-jianying.ts'
import { cutDirectory } from '../src/muse-cut-project.ts'
import type { CutState, CutTransition } from '../src/muse-cut-state.ts'

/** Stands in for the Python generator: reads the request it is given and answers as the real one does. */
const fakeGenerator = `
const fs = require('node:fs'), path = require('node:path');
const [request, root] = process.argv.slice(1);
const input = JSON.parse(fs.readFileSync(request, 'utf8'));
const target = path.join(root, input.name);
fs.mkdirSync(target);
console.log(JSON.stringify({ success: true, drafts_created: 1, editor_open_verified: false, warnings: ['check it in the editor'], quality: 'needs_review',
  library: { name: 'pyJianYingDraft', version: '0.3.1' },
  drafts: [{ episode: String(input.episode), name: input.name, path: target, id: 'id-1', success: true, error: '', quality: 'needs_review', warnings: [], saved: true,
    subtitle_font: { requested: null, required: false, status: 'unrequested', delivery_ready: false, binding_verified: false } }],
  mapped_transitions: input.transitions.map(t => ({ type: t.type, name: t.name })), dropped_transitions: input.dropped_transitions }));
`

const seam = (type: string, ms: number, from: string, to: string, direction: CutTransition['direction'] = 'left'): CutTransition => ({
  type, ms, direction, from, to, xfade: 'fade', fit: 'exact',
})

function cutOf(src: string, transitions: CutTransition[]): CutState {
  const segment = (id: string, from: number, ms: number, volume = 1) => ({
    id, segment: id, src, srcInMs: from, srcOutMs: from + ms, episodeFromMs: from, startMs: from, ms, volume,
  })
  return {
    version: 1, episode: 3, fps: 30, watermark: true, totalMs: 9500, transitions,
    segments: [segment('seg:s1', 0, 4000), segment('seg:s3', 4000, 5500, 0.5)],
    cues: [], timelineCues: [{ cue: 'c1', startMs: 300, endMs: 2200, text: '你以为我不敢吗' }, { cue: 'c2', startMs: 5000, endMs: 5000, text: '空' }],
  }
}

it('turns a cut into the request: microseconds, 剪映 transition names, what was left out, the lines that have a length', () => {
  const cut = cutOf('/p/e3.mp4', [seam('whip-pan', 800, 'seg:s1', 'seg:s3', 'right'), seam('rack-focus', 500, 'seg:s1', 'seg:s3')])
  const request = cutDraftRequest(cut, { name: 'd', width: 1080, height: 1920, fps: 30, subtitleFont: '朱雀仿宋' })
  expect(request).toMatchObject({
    name: 'd', episode: 3, width: 1080, height: 1920, fps: 30, watermark: true, subtitle_font: '朱雀仿宋',
    segments: [{ id: 'seg:s1', src: '/p/e3.mp4', src_in_us: 0, duration_us: 4_000_000, start_us: 0, volume: 1 },
      { id: 'seg:s3', src_in_us: 4_000_000, duration_us: 5_500_000, start_us: 4_000_000, volume: 0.5 }],
    transitions: [{ type: 'whip-pan', from: 'seg:s1', to: 'seg:s3', name: '向右', duration_us: 800_000, approximate: 'the motion blur' }],
    dropped_transitions: [{ type: 'rack-focus', reason: '剪映里没有对应的转场' }],
    cues: [{ text: '你以为我不敢吗', start_us: 300_000, end_us: 2_200_000 }],
  })
  expect(cutDraftRequest(cut, { name: 'd', width: 1, height: 1, fps: 1 })).not.toHaveProperty('subtitle_font')
})

it('reads the project and the episode from the path of a cut file, and refuses any other path', () => {
  expect(projectOfCutFile('/work/drama/exports/cut/ep03/cut.json')).toEqual({ project: '/work/drama', episode: 3 })
  for (const bad of ['/work/drama/exports/cut/ep03/other.json', '/work/drama/exports/cut/03/cut.json', '/work/drama/exports/x/ep03/cut.json',
    '/work/drama/out/cut/ep03/cut.json', '/work/cut.json']) expect(() => projectOfCutFile(bad), bad).toThrow(/cut_file/)
})

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'muse-cut-draft-')))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  await ctx.plugin(LocalSubprocessRuntime)
  const project = join(root, 'drama')
  const drafts = join(root, 'drafts')
  await mkdir(join(project, 'editing'), { recursive: true })
  await mkdir(drafts)
  await writeFile(join(project, 'e3.mp4'), 'video')
  await writeFile(join(project, 'editing', '03-timeline.json'), JSON.stringify({ clips: [], delivery: { width: 720, height: 1280, fps: 24 } }))
  const config = { source: root, pythonPath: process.execPath, timeoutMs: 30000, graceMs: 100, maxInputBytes: 65536, maxOutputBytes: 65536,
    ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' } satisfies Config
  return { root, ctx, project, drafts, config }
}

it('writes the request beside the cut and returns the draft with the transitions it placed and the ones it left out', async () => {
  const f = await fixture()
  const spawn = f.ctx.subprocess.spawn.bind(f.ctx.subprocess)
  const spy = vi.spyOn(f.ctx.subprocess, 'spawn').mockImplementation(spec => spawn({ ...spec, argv: [process.execPath, '-e', fakeGenerator, spec.argv[3] ?? '', spec.argv[4] ?? ''] }))
  const cut = cutOf(join(f.project, 'e3.mp4'), [seam('cross-dissolve', 500, 'seg:s1', 'seg:s3'), seam('custom-shader', 500, 'seg:s1', 'seg:s3')])
  const result = await generateCutDraft(f.ctx.subprocess, { project: f.project, cut, draftsDir: f.drafts, namePrefix: 'ep/x-' }, { ...f.config, subtitleFontFamily: '朱雀仿宋' })
  expect(result).toMatchObject({
    success: true, drafts_created: 1, quality: 'needs_review', library: { name: 'pyJianYingDraft' },
    mapped_transitions: [{ type: 'cross-dissolve', name: '叠化' }], dropped_transitions: [{ type: 'custom-shader', reason: '剪映里没有对应的转场' }],
  })
  const written = JSON.parse(await readFile(join(cutDirectory(f.project, 3), 'jianying-request.json'), 'utf8')) as { name: string; width: number; height: number; fps: number; subtitle_font: string }
  expect(written).toMatchObject({ width: 720, height: 1280, fps: 24, subtitle_font: '朱雀仿宋' })
  expect(written.name).toMatch(/^ep-x-第03集-剪辑-\d{8}T\d{6}$/u)
  expect(result.drafts[0]?.name).toBe(written.name)
  expect(spy.mock.calls[0]?.[0].argv[2]).toMatch(/generate_cut_draft\.py$/u)
})

it('refuses a cut that reads a video outside the project, a request too large, and a missing editor root', async () => {
  const f = await fixture()
  const outside = join(f.root, 'outside.mp4')
  await writeFile(outside, 'x')
  const draft = async (src: string, config: Config = f.config, draftsDir = f.drafts) => (
    await generateCutDraft(f.ctx.subprocess, { project: f.project, cut: cutOf(src, []), draftsDir }, config))
  await expect(draft(outside)).rejects.toThrow(/outside the project/)
  const inside = join(f.project, 'e3.mp4')
  await expect(draft(inside, { ...f.config, maxInputBytes: 100 })).rejects.toThrow(/input limit/)
  await expect(draft(inside, f.config, join(f.root, 'nothing'))).rejects.toThrow()
})
