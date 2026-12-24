import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ToolCallId, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { expect, it, onTestFinished } from 'vitest'
import { nativeOrderFacts } from '../src/goal-local-handoff.ts'
import { recordUpscaleProject, upscaleIntent } from '../src/upscale-intent.ts'
import { assertNamedVideoProject, captureEpisodeContext, contextPath, paidVideoIntent, readNamedProjectWitness,
  scopeWitness } from '../src/video-intent.ts'

function selection() {
  const cwd = mkdtempSync(join(tmpdir(), 'named-output-'))
  onTestFinished(() => { rmSync(cwd, { recursive: true, force: true }) })
  writeFileSync(join(cwd, 'project_config.json'), JSON.stringify({ jubian_script_id: 19 }))
  const session = Session.create(SessionId('named-output'))
  const header = { ...session.header, cwd }
  const say = (text: string) => session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text }],
  }), { surfaceOp: 'append' })
  const previous = say('剧变项目19，按剧本制作《北湾旧事》第3到6集的视频，用 HappyWan 480p，已提交的不要重复下单。')
  const request = say('第3到6集按剧本做成视频，全部转高清。')
  const video = paidVideoIntent.apply(paidVideoIntent.apply(paidVideoIntent.init(header, SessionLogOffset(0)), previous), request)
  const state = upscaleIntent.apply(upscaleIntent.apply(upscaleIntent.init(header, SessionLogOffset(0)), previous), request)
  return { cwd, session, source: request.data.id, video, state, say }
}

it('keeps an original project name and a collective output selection separate from any accepted card', async () => {
  const { cwd, session, source, video, state } = selection()
  const project = { scriptId: 19, projectDir: cwd }
  const title = '北湾旧事'
  const signal = new AbortController().signal
  const scope = nativeOrderFacts.scopedEpisodes(video, source, false)
  expect(scope?.terms).toMatchObject({ title, missing: true, selectedModel: true, project: 19 })
  expect(state.choice).toMatchObject({ source, output: true, slots: [{ episodes: [3, 4, 5, 6], packs: [] }] })
  if (state.choice?.slots[0] === undefined) throw new Error('Missing first upscale selection slot')
  expect(scope?.episodes).toEqual(state.choice?.slots[0].episodes)
  captureEpisodeContext(cwd, session.id, video)
  recordUpscaleProject(cwd, session.id, state, source, video)
  const record = contextPath(cwd, session.id, source)
  expect(readFileSync(record + '.pack', 'utf8')).toBe(scopeWitness(video))
  expect(existsSync(record)).toBe(false)
  expect(existsSync(record + '.upscale')).toBe(false)
  expect(state.choice?.submitted).toBeUndefined()
  expect(await readNamedProjectWitness(cwd, session.id, source, title, project, signal)).toBeTruthy()
  expect(await readNamedProjectWitness(cwd, session.id, source, title, { ...project, scriptId: 20 }, signal)).toBeUndefined()
  await expect(assertNamedVideoProject(cwd, session.id, video, { ...project, readProjectTitle: async () => title }))
    .resolves.toBeUndefined()
  await expect(assertNamedVideoProject(cwd, session.id, video, { ...project, readProjectTitle: async () => '别剧' })).rejects.toThrow()
})

it.each(['replayed', 'uncertain', 'other-key', 'other-step', 'stopped', 'lost'])(
  'does not adopt a generation result from a %s submission', (reason) => {
    const { session, state, say } = selection()
    const callId = ToolCallId('named-submit')
    const key = 'a'.repeat(64)
    const sending = upscaleIntent.apply(state, session.append('tool/call', { turn: 2, step: 1, callId, name: 'jubian_storyboard',
      arguments: JSON.stringify({ method: 'submit_video', idempotency_key: key }) }))
    expect(Object.keys(sending.choice?.sending ?? {})).toHaveLength(1)
    const current = reason === 'lost' ? upscaleIntent.onHistoryLoss(sending)
      : reason === 'stopped' ? upscaleIntent.apply(sending, say('暂停，不再提交。')) : sending
    const text = JSON.stringify({ status: 'submitted', outcome: 'accepted', task_id: 91, preview_path: 'other',
      put_sent: true, replayed: reason === 'replayed', put_ambiguous: reason === 'uncertain',
      response_sha256: 'b'.repeat(64), idempotency_key: reason === 'other-key' ? 'c'.repeat(64) : key })
    const result = session.append('tool/result', { turn: 2, step: reason === 'other-step' ? 2 : 1,
      message: createToolResultMessage({ callId, isError: false, content: [{ type: 'text', text }] }) }, { surfaceOp: 'append' })
    expect(upscaleIntent.apply(current, result).choice?.submitted ?? []).toEqual([])
  },
)

it('retains only the matching accepted card and consumes the call receipt once during history replay', () => {
  const { session, state } = selection()
  const callId = ToolCallId('accepted-original')
  const key = 'a'.repeat(64)
  const digest = 'b'.repeat(64)
  const preview = 'synthetic-preview.json'
  const resultUrl = 'https://media.example.test/original.mp4'
  const call = session.append('tool/call', { turn: 2, step: 1, callId, name: 'jubian_storyboard',
    arguments: JSON.stringify({ method: 'submit_video', storyboard_id: 41, idempotency_key: key }) })
  const receipt = { status: 'submitted', outcome: 'accepted', task_id: '91', preview_path: preview, put_sent: true,
    replayed: false, response_sha256: digest, idempotency_key: key, result_urls: [resultUrl] }
  const result = session.append('tool/result', { turn: 2, step: 1, message: createToolResultMessage({ callId,
    isError: false, content: [{ type: 'text', text: JSON.stringify({ results: [
      { ...receipt, task_id: '92', storyboard_id: 42 }, receipt,
    ] }) }],
  }) }, { surfaceOp: 'append' })
  const projected = upscaleIntent.apply(upscaleIntent.apply(state, call), result)
  expect(projected.choice).toMatchObject({ sending: {}, submitted: [{ task: 91, card: 41, key, returned: true,
    receipt: createHash('sha256').update(JSON.stringify([preview, digest, resultUrl])).digest('hex') }] })
  expect(upscaleIntent.apply(projected, result)).toBe(projected)
})
