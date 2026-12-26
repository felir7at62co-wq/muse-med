/** Selected local originals through subtitle assembly, FFmpeg prepare, draft requests and stale-draft refusal. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import LocalSubprocess from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as EpisodeSubtitles from '@deepseek-ai/dsh-tool-episode-subtitles'
import { createMediaToolkit, fileSha256, readSubtitleClockReceipt, sourceClockSha256, subtitleClockPath, writeSubtitleClock }
  from '@deepseek-ai/dsh-tool-episode-render/subtitles'
import { localEpisodeSelection } from '@deepseek-ai/dsh-tool-episode-subtitles/selection'
import { hasMedia, makeShot, scriptedAccount } from '../../../packages/drama/tool-episode-subtitles/tests/real-project.ts'
import { configurationFixture } from '../../../packages/settings/settings/tests/configuration-fixture.ts'
import { runDraftBatch } from '../src/jianying-batch.ts'
import * as JianyingDraft from '../src/jianying-draft.ts'

async function localPicks(root: string) {
  const editing = join(root, 'editing'), manifest = join(editing, '01-shots.json'), srt = join(editing, '01.srt')
  const transcripts = join(root, 'transcript', 'shots')
  await mkdir(editing)
  await mkdir(transcripts, { recursive: true })
  const take = async (shot: number, video: string, seconds: number, frequency: number, text: string) => {
    makeShot(join(root, video), seconds, frequency)
    const hash = await fileSha256(join(root, video))
    const transcript = { version: 1, audio_sha256: hash, samples: seconds * 16_000, silent: false,
      pack: { sha256: hash, receipt: 'fixture', offset_samples: 0 }, flags: [],
      words: Array.from(text, (char, index) => ({ start: 0.1 + index * 0.25, end: 0.3 + index * 0.25, text: char, seg: 1 })) }
    await writeFile(join(transcripts, `${hash}.json`), JSON.stringify(transcript))
    return { shot, package: shot, video, expected_video_sha256: hash, lines: [text] }
  }
  const first = await take(1, 'p1-a.mp4', 1, 300, '第一条')
  const second = await take(1, 'p1-b.mp4', 2, 400, '第二条')
  const last = await take(2, 'p2.mp4', 1, 500, '下一包')
  const select = async (row: typeof first) => {
    const bytes = JSON.stringify({ episode: '01', total_shots: 2, shots: [row, last] })
    await writeFile(manifest, bytes)
    return bytes
  }
  const original = await select(second)
  return { editing, manifest, srt, first, second, last, select, original }
}

it.runIf(hasMedia)('checks the selected originals and ordered clock before creating or reusing a draft', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-local-draft-'))
  try {
    const { editing, manifest, srt, first, second, last, select, original } = await localPicks(root)
    const media = { ffmpegPath: process.env.DSH_FFMPEG_PATH ?? 'ffmpeg', ffprobePath: process.env.DSH_FFPROBE_PATH ?? 'ffprobe' }
    const toolkit = createMediaToolkit({ ffmpeg: media.ffmpegPath, ffprobe: media.ffprobePath })
    const requests: string[][] = []
    const draft = () => runDraftBatch({ project: root, display: root, draftsDir: join(root, 'candidates'), episodes: [1],
      namePrefix: 'unit-', switches: { music: false, ending: false } }, { ...media, skillsDir: root, maxEpisodesPerCall: 1,
      generate: async (file, drafts) => {
        const request = JSON.parse(await readFile(file, 'utf8')) as { videos: string[]; timeline: string; subtitle_srt: string }
        const path = join(drafts, String(requests.length))
        await mkdir(path, { recursive: true })
        requests.push(await Promise.all(request.videos.map(video => fileSha256(video))))
        expect(request.subtitle_srt).toBe(srt)
        return { path, musicMissing: false }
      } })

    expect(await draft()).toMatchObject({ refused: [{ reason: 'subtitles_missing' }],
      next: { tool: 'episode_subtitles', args: { method: 'build', episodes: [1] } } })
    const selected = await localEpisodeSelection(root, 1, toolkit)
    if (selected.kind !== 'ok') throw new Error('Missing local picks')
    const before = '1\n00:00:00,100 --> 00:00:00,800\n第二条\n'
    const { rules_sha256, ...inputs } = selected.inputs
    await writeFile(srt, before)
    await writeSubtitleClock(srt, before, '01', selected.clock, undefined,
      { producer: 'episode_subtitles', rules_sha256, inputs, review_pending: 0 })
    const clock = await readSubtitleClockReceipt(srt)
    if (clock?.receipt.version !== 2) throw new Error('Missing generated clock')
    const receipt = clock.receipt
    expect(receipt.shots).toMatchObject([{ shot: 1, duration_us: 2_000_000, video_sha256: second.expected_video_sha256,
      audio_sha256: second.expected_video_sha256 }, { shot: 2, video_sha256: last.expected_video_sha256 }])
    expect(await draft()).toMatchObject({ created: [{ episode: 1 }], refused: [] })
    expect(requests).toEqual([[second.expected_video_sha256, last.expected_video_sha256]])
    expect(await readFile(manifest, 'utf8')).toBe(original)
    const prepared = JSON.parse(await readFile(join(editing, '01-sources.json'), 'utf8')) as object
    expect(prepared).toMatchObject({ shots: [{ sha256: second.expected_video_sha256 }, { sha256: last.expected_video_sha256 }],
      timeline_clips: [{ shot: 1, start_us: 0 }, { shot: 2, start_us: 2_000_000 }] })
    expect(await draft()).toMatchObject({ created: [], existing: [{ episode: 1 }] })

    const reversed = [...receipt.shots].reverse()
    for (const bad of ['{', JSON.stringify({ ...receipt, episode: '02' }), JSON.stringify({ ...receipt, producer: 'other' }),
      JSON.stringify({ ...receipt, source_clock_sha256: '0'.repeat(64) }),
      JSON.stringify({ ...receipt, shots: reversed, source_clock_sha256: sourceClockSha256('01', reversed) })]) {
      await writeFile(subtitleClockPath(srt), bad)
      expect(await draft()).toMatchObject({ existing: [], created: [], refused: [{ reason: 'subtitles_unverified' }] })
    }
    await writeFile(subtitleClockPath(srt), clock.text)
    await select({ ...second, video: first.video })
    expect(await draft()).toMatchObject({ refused: [{ reason: 'not_selected', detail: 'selection_changed', shots: [1] }] })
    expect(await readFile(srt, 'utf8')).toBe(before)

    await select(first)
    expect(await draft()).toMatchObject({ created: [], existing: [], refused: [{ reason: 'subtitles_stale', changed_shots: [1] }] })
    expect(requests).toHaveLength(1)
    await rm(join(root, last.video))
    expect(await draft()).toMatchObject({ created: [], existing: [], refused: [{ detail: 'selection_missing', shots: [2] }] })
  } finally { await rm(root, { recursive: true, force: true }) }
}, 60_000)

const pythonPath = process.env.DSH_TEST_MEDIA_PYTHON
it.runIf(hasMedia && pythonPath && process.platform !== 'win32')(
  'builds editable drafts through the Loader from local picks and leaves the first candidate intact after a change', async () => {
    const root = await mkdtemp(join(tmpdir(), 'muse-local-editor-'))
    try {
      const { first, second, last, select, srt } = await localPicks(root)
      const drafts = join(root, 'drafts-library')
      await mkdir(drafts)
      const gateway = await scriptedAccount(root, new Map())
      const media = { pythonPath, ffmpegPath: process.env.DSH_FFMPEG_PATH ?? 'ffmpeg', ffprobePath: process.env.DSH_FFPROBE_PATH ?? 'ffprobe' }
      const { ctx } = await configurationFixture({ hmr: false, rows: [
        { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
        { id: 'subprocess', name: 'cordis:subprocess' }, { id: 'account', name: 'cordis:account' },
        { id: 'captions', name: 'cordis:captions', config: media },
        { id: 'draft', name: 'cordis:draft', config: { ...media, source: root, timeoutMs: 60_000, graceMs: 1_000,
          maxInputBytes: 1_048_576, maxOutputBytes: 1_048_576 } },
      ], builtins: { prompt: SystemPrompt, tools: Tools, subprocess: LocalSubprocess,
        account: gateway.plugin, captions: EpisodeSubtitles, draft: JianyingDraft } })
      await ctx.plugin(NativeToolExecutor)
      let calls = 0
      const run = async (name: string) => {
        const result = await executeModelToolFixture(ctx, { name, callId: ToolCallId(`call-${++calls}`),
          signal: new AbortController().signal, arguments: { source: 'local', project: root, episodes: [1],
            ...(name === 'jianying_draft' ? { drafts_dir: drafts, switches: { music: false, ending: false, watermark: false } } : {}) } })
        expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
        return JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>
      }
      const create = async (selected: typeof second, seconds: number) => {
        const built = await run('episode_subtitles')
        expect(built).toMatchObject({ ready: [1], asr: { new_seconds: 0 } })
        if (selected === first) expect(built.changed).toEqual({ 1: [1] })
        expect(await readFile(srt, 'utf8')).toContain(`00:00:0${seconds},100`)
        const result = await run('jianying_draft')
        expect(result).toMatchObject({ created: [{ episode: 1 }], refused: [] })
        const path = (result.created as { path: string }[])[0]!.path
        const file = join(path, 'draft_content.json')
        const content = JSON.parse(await readFile(file, 'utf8')) as {
          tracks: { type: string; segments: { target_timerange: { start: number; duration: number } }[] }[]
          materials: { texts: { content: string }[] }
        }
        expect(content.tracks.find(track => track.type === 'video')?.segments.map(segment => segment.target_timerange))
          .toEqual([{ start: 0, duration: seconds * 1_000_000 }, { start: seconds * 1_000_000, duration: 1_000_000 }])
        expect(content.materials.texts.some(row => row.content.includes(selected.lines[0]!))).toBe(true)
        expect(JSON.parse(await readFile(join(path, 'muse-episode-source.json'), 'utf8'))).toMatchObject({
          episode: '01', track_verification: 'independent-v1', subtitle_sha256: await fileSha256(srt),
          videos: [{ shot: 1, sha256: selected.expected_video_sha256 }, { shot: 2, sha256: last.expected_video_sha256 }] })
        return file
      }
      const oldFile = await create(second, 2), oldHash = await fileSha256(oldFile)
      await select({ ...second, video: first.video })
      expect(await run('episode_subtitles')).toMatchObject({ blocked: [{ reason: 'selection_changed', shots: [1] }] })
      await select(first)
      expect(await run('jianying_draft')).toMatchObject({ created: [], refused: [{ reason: 'subtitles_stale', changed_shots: [1] }] })
      expect(await create(first, 1)).not.toBe(oldFile)
      expect(await fileSha256(oldFile)).toBe(oldHash)
      expect(gateway.approvals).toEqual([])
      expect(gateway.submits).toEqual([])
    } finally { await rm(root, { recursive: true, force: true }) }
  }, 120_000)
