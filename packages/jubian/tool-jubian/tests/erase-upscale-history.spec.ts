/** Historical provider reads identify initial outputs after later processing changed their current URL. */
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionLogOffset } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import { expect, it, onTestFinished } from 'vitest'
import { createJubianEraseUpscaleSourceProofs, type JubianEraseUpscaleSourceInput } from '../src/erase-upscale-source.ts'
import { createJubianEraseUpscaleHistory } from '../src/erase-upscale-history.ts'

const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const scriptId = 7241, storyboardId = 3202113, episodeId = 181714

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'erase-upscale-history-')))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  const ready = Promise.withResolvers<Awaited<ReturnType<typeof createJubianEraseUpscaleSourceProofs>>>()
  await ctx.plugin({ inject: ['sessionProjections'], async apply(scope: Context) {
    ready.resolve(await createJubianEraseUpscaleSourceProofs(scope))
  } }).await()
  const proof = await ready.promise
  const history = await createJubianEraseUpscaleHistory(ctx)
  const owner = ctx.sessions.create(), reviewer = ctx.sessions.create()
  const workspace = { id: 'history-workspace', createdAt: '2026-12-05', path: root, sessionIds: [owner.id, reviewer.id] }
  ctx.provide('workspaceRegistry', { list: () => [workspace], get: () => workspace } as never)
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId }))
  await mkdir(join(root, 'episode_packages', '10'), { recursive: true })
  await writeFile(join(root, 'episode_packages', '10', 'package.json'), JSON.stringify({ episode: '10', script_id: scriptId,
    video_tasks: [{ storyboard_id: storyboardId, task_id: 1131108 }] }))
  let step = 0
  const record = (name: string, args: object, body: object, linked = true, session: Session = owner) => {
    const address = { turn: 1, step: ++step }, callId = ToolCallId(`history-${String(step)}`)
    const call = session.append('tool/call', { ...address, name, callId, arguments: JSON.stringify(args) })
    session.append('tool/result', { ...address, message: createToolResultMessage({ callId, isError: false,
      content: [{ type: 'text', text: JSON.stringify(body) }] }) }, {
      surfaceOp: 'append', ...(linked ? { sourceEventSeqs: [call.seq] } : {}),
    })
  }
  const file = async (name: string, taskId: number, subtaskId: number, resultId: number) => {
    const url = `https://example.invalid/${name}.mp4`, urlSha256 = hash(url), requested = join(root, `${name}.bin`)
    const path = join(root, `${name}-resume-${urlSha256.slice(0, 12)}-1.mp4`)
    const receiptPath = `${requested}.jubian-video-${urlSha256.slice(0, 16)}.json`
    const sha256 = hash(name), bytes = Buffer.byteLength(name)
    const result = { path, source_sha256: urlSha256, sha256: `sha256:${sha256}`, bytes, kind: 'video',
      media_type: 'video/mp4', download_receipt_path: receiptPath, reused: false }
    await writeFile(path, name)
    await writeFile(receiptPath, JSON.stringify({ version: 1, ...result }))
    return { url, requested, result, binding: { taskId, subtaskId, resultId, path, receiptPath, sha256, urlSha256 } }
  }
  const original = await file('original', 1131108, 1695751, 1704026)
  const erased = await file('erased', 1131909, 1696552, 1704827)
  const hd = await file('hd', 1131912, 1696555, 1704830)
  const input = { projectDir: root, scriptId, storyboardId, episode: 10, original: original.binding,
    erasure: erased.binding, upscaled: hd.binding, evidenceSessionId: owner.id,
  } satisfies JubianEraseUpscaleSourceInput & { episode: number }
  const task = (target: typeof erased, type: 10 | 20, parent: typeof original) => ({ task_id: target.binding.taskId,
    task_type: type, script_id: scriptId, episode_id: episodeId, episode_count: 10,
    first_result_id: parent.binding.resultId, parent_result_id: parent.binding.resultId, status: 'succeeded' })
  const base = (target: typeof original, type: 1 | 10 | 20, latest: typeof original, latestType: 1 | 10 | 20) => ({
    subtask_id: target.binding.subtaskId, parent_task_id: target.binding.taskId, first_result_id: target.binding.resultId,
    ...(type === 1 ? { storyboard_id: storyboardId } : {}), status: 'succeeded', base_video_url: target.url,
    video_url: latest.url, last_task_type: latestType,
    last_stage: latestType === 1 ? 'generate' : latestType === 10 ? 'erase_subtitle' : 'upscale',
    subtitle_erased: type !== 20, upscaled: true,
    versions: [{ task_type: type, stage: type === 1 ? 'generate' : type === 10 ? 'erase_subtitle' : 'upscale',
      result_id: target.binding.resultId, status: 'succeeded', video_url: latest.url }],
  })
  const bodies = {
    sources: { sources: { script_id: scriptId, storyboard_id: storyboardId, status: 'available', complete: true,
      sources: [{ task_id: original.binding.taskId, subtask_id: original.binding.subtaskId,
        first_result_id: original.binding.resultId, status: 'succeeded', base_video_url: original.url, video_url: erased.url }] } },
    erasedTask: task(erased, 10, original), hdTask: task(hd, 20, erased),
    original: base(original, 1, erased, 10), erased: base(erased, 10, hd, 20), hd: base(hd, 20, hd, 20),
  }
  const recordHistory = (options: { lists?: boolean; linked?: boolean; noSources?: boolean; noDownload?: boolean } = {}) => {
    if (!options.noSources) record('jubian_video', { method: 'sources', script_id: scriptId, storyboard_id: storyboardId }, bodies.sources)
    for (const result of [bodies.erasedTask, bodies.hdTask]) {
      if (options.lists) {
        record('jubian_video', { method: 'tasks', script_id: scriptId, task_type: result.task_type,
          parent_result_id: result.parent_result_id }, { tasks: {
          scope: { script_id: scriptId, task_type: result.task_type, parent_result_id: result.parent_result_id },
          rows: [result], total: 1, complete: true, total_verified: true, has_more: false, project_complete: false,
        } }, options.linked)
      } else record('jubian_video', { method: 'task', task_id: result.task_id }, { task: result }, options.linked)
    }
    for (const row of [bodies.original, bodies.erased, bodies.hd]) record('jubian_video', {
      method: 'subtasks', task_id: row.parent_task_id,
    }, { subtasks: { total: 1, rows: [row], complete: true, total_verified: true, has_more: false } }, options.linked)
    if (!options.noDownload) for (const target of [original, erased, hd]) record('jubian_media', {
      method: 'download', media_kind: 'video', media_url: target.url, output_path: target.requested, resume: true,
    }, target.result, options.linked)
  }
  const signal = new AbortController().signal
  const verify = (value: JubianEraseUpscaleSourceInput = input) => proof.verify(reviewer, value, signal)
  const lookup = () => proof.lookup(owner, { projectDir: root, scriptId, storyboardId, episode: 10,
    taskId: original.binding.taskId }, signal)
  return { ctx, root, workspace, owner, reviewer, input, bodies, original, erased, hd, record, recordHistory,
    verify, lookup, signal, history }
}

it('finds a native historical chain after stage advancement without inventing accepted submissions', async () => {
  const f = await fixture()
  f.recordHistory()
  await expect(f.lookup()).resolves.toMatchObject({ status: 'found', chain: f.input })
  await expect(f.verify()).resolves.toBeUndefined()
  expect(f.owner.snapshotEvents().some(event => event.type === 'tool/call' && /"method":"(?:upscale|erase_subtitle)"/u.test(event.data.arguments))).toBe(false)
})

it('verifies provider-returned parent edges from complete filtered task pages', async () => {
  const f = await fixture()
  f.recordHistory({ lists: true })
  await expect(f.verify()).resolves.toBeUndefined()
})

it.each(['erase parent', 'HD parent', 'script', 'episode', 'episode identity', 'result identity', 'initial version', 'current URL',
  'clean base', 'card', 'duplicate initial version', 'failed task'] as const)('rejects a history chain with a mismatched %s', async (condition) => {
  const f = await fixture()
  if (condition === 'erase parent') f.bodies.erasedTask.parent_result_id++
  if (condition === 'HD parent') f.bodies.hdTask.parent_result_id++
  if (condition === 'script') f.bodies.erasedTask.script_id++
  if (condition === 'episode') f.bodies.erasedTask.episode_count++
  if (condition === 'episode identity') f.bodies.hdTask.episode_id++
  if (condition === 'result identity') f.bodies.erased.first_result_id++
  if (condition === 'initial version') f.bodies.erased.versions[0]!.task_type = 20
  if (condition === 'current URL') f.bodies.erased.versions[0]!.video_url = f.erased.url
  if (condition === 'clean base') f.bodies.erased.base_video_url = f.hd.url
  if (condition === 'card') f.bodies.original.storyboard_id = storyboardId + 1
  if (condition === 'duplicate initial version') f.bodies.erased.versions.push({ ...f.bodies.erased.versions[0]! })
  if (condition === 'failed task') f.bodies.erasedTask.status = 'failed'
  f.recordHistory()
  await expect(f.verify()).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
})

it.each(['sources', 'downloads', 'causal link'] as const)('rejects missing native %s even when valid-looking files exist', async (missing) => {
  const f = await fixture()
  f.recordHistory({ noSources: missing === 'sources', noDownload: missing === 'downloads', linked: missing !== 'causal link' })
  await expect(f.verify()).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
})

it('does not use a requested task-page parent as proof when the returned row names another parent', async () => {
  const f = await fixture()
  f.recordHistory({ lists: true })
  f.record('jubian_video', { method: 'tasks', script_id: scriptId, task_type: 20, parent_result_id: f.erased.binding.resultId }, {
    tasks: { scope: { script_id: scriptId, task_type: 20, parent_result_id: f.erased.binding.resultId },
      rows: [{ ...f.bodies.hdTask, parent_result_id: f.original.binding.resultId }], total: 1,
      complete: true, total_verified: true, has_more: false },
  })
  await expect(f.verify()).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
})

it('requires the explicit current episode and its unchanged native package binding', async () => {
  const f = await fixture()
  f.recordHistory()
  const { episode: _episode, ...missing } = f.input
  await expect(f.verify(missing)).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
  await expect(f.verify({ ...f.input, episode: 11 })).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
  await writeFile(join(f.root, 'episode_packages', '10', 'package.json'), JSON.stringify({ episode: '10', script_id: scriptId,
    video_tasks: [{ storyboard_id: storyboardId, task_id: f.hd.binding.taskId }] }))
  await expect(f.verify()).rejects.toThrow('SOURCE_ERASE_UPSCALE_EPISODE')
})

it('keeps archived or imported evidence outside the requesting workspace rejected', async () => {
  const f = await fixture()
  f.recordHistory()
  f.workspace.sessionIds = [f.reviewer.id]
  await expect(f.verify()).rejects.toThrow('SOURCE_ERASE_UPSCALE_OWNER')
})

it('checks actual media bytes and download receipt identities after native history matches', async () => {
  const f = await fixture()
  f.recordHistory()
  await writeFile(f.erased.binding.path, 'modified')
  await expect(f.verify()).rejects.toThrow('SOURCE_ERASE_UPSCALE_CHANGED')
})

it.each(['arbitrary alias', 'out-of-range alias', 'sidecar', 'source URL', 'reused'] as const)('rejects a native-looking download with an invalid %s', async (condition) => {
  const f = await fixture()
  if (condition === 'arbitrary alias' || condition === 'out-of-range alias') {
    const name = condition === 'arbitrary alias' ? 'other.mp4' : `erased-resume-${f.erased.binding.urlSha256.slice(0, 12)}-100.mp4`
    const path = join(f.root, name)
    await copyFile(f.erased.binding.path, path)
    f.erased.result.path = path
    f.input.erasure.path = path
  }
  if (condition === 'sidecar') f.erased.result.download_receipt_path = join(f.root, 'unrelated.json')
  if (condition === 'source URL') f.erased.result.source_sha256 = hash('another provider URL')
  if (condition === 'reused') f.erased.result.reused = true
  f.recordHistory()
  await expect(f.verify()).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
})

it.each([0, 99])('accepts exactly the native MP4 resume candidate %s with its original sidecar', async (attempt) => {
  const f = await fixture()
  const name = attempt === 0 ? 'erased.mp4' : `erased-resume-${f.erased.binding.urlSha256.slice(0, 12)}-${String(attempt)}.mp4`
  const path = join(f.root, name)
  await copyFile(f.erased.binding.path, path)
  f.erased.result.path = path
  f.input.erasure.path = path
  await writeFile(f.erased.binding.receiptPath, JSON.stringify({ version: 1, ...f.erased.result }))
  f.recordHistory()
  await expect(f.verify()).resolves.toBeUndefined()
})

it('refolds historical facts from a checkpoint and excludes inherited native events', async () => {
  const f = await fixture()
  f.recordHistory()
  const events = f.owner.snapshotEvents(), checkpoint = f.ctx.sessionProjections.checkpoint(f.owner)
  const restored = f.ctx.sessionProjections.restore(checkpoint, events, SessionLogOffset(0), f.owner.header, SessionLogOffset(0))
  const replayed = f.ctx.sessionProjections.restore({}, events, SessionLogOffset(0), f.owner.header, SessionLogOffset(0))
  expect(restored.checkpoint.jubianEraseUpscaleHistory).toEqual(replayed.checkpoint.jubianEraseUpscaleHistory)
  const fork = f.ctx.sessions.create(undefined, { seed: events,
    inheritedEventCount: SessionLogOffset(events.length), meta: { isSeeded: true } })
  f.workspace.sessionIds.push(fork.id)
  await expect(f.verify({ ...f.input, evidenceSessionId: fork.id })).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
})

it.each(['missing', 'scope', 'duplicate', 'partial'] as const)('invalidates prior sources after a renewed %s source read', async (condition) => {
  const f = await fixture()
  f.recordHistory()
  const source = f.bodies.sources.sources, first = source.sources[0]
  if (first === undefined) throw Error('Fixture source must exist')
  const body = condition === 'missing' ? {} : { sources: { ...source,
    ...(condition === 'scope' ? { storyboard_id: storyboardId + 1 } : {}),
    ...(condition === 'duplicate' ? { sources: [first, first] } : {}),
    ...(condition === 'partial' ? { complete: false } : {}),
  } }
  f.record('jubian_video', { method: 'sources', script_id: scriptId, storyboard_id: storyboardId }, body)
  await expect(f.verify()).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
})

it.each(['task', 'script', 'page', 'duplicate', 'empty'] as const)('invalidates a renewed task read with an invalid %s', async (condition) => {
  const f = await fixture()
  f.recordHistory()
  const row = f.bodies.erasedTask
  if (condition === 'task' || condition === 'script') f.record('jubian_video', {
    method: 'task', script_id: scriptId, task_id: row.task_id,
  }, { task: { ...row, ...(condition === 'task' ? { task_id: row.task_id + 1 } : { script_id: scriptId + 1 }) } })
  else f.record('jubian_video', { method: 'tasks', script_id: scriptId, task_type: 10, parent_result_id: row.parent_result_id }, {
    tasks: { scope: { script_id: scriptId, task_type: 10, parent_result_id: row.parent_result_id },
      rows: condition === 'empty' ? [] : condition === 'duplicate' ? [row, row] : [row],
      total: condition === 'duplicate' ? 2 : 1, complete: condition !== 'page', total_verified: true, has_more: false },
  })
  await expect(f.verify()).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
})

it.each(['missing page', 'wrong total', 'duplicate child', 'missing version', 'null markers', 'one null marker'] as const)(
  'invalidates a renewed subtask read with %s', async (condition) => {
    const f = await fixture()
    f.recordHistory()
    const row = f.bodies.erased
    const changed = { ...row, ...(condition === 'missing version' ? { versions: [] } : {}),
      ...(condition === 'null markers' ? { last_stage: null, last_task_type: null } : {}),
      ...(condition === 'one null marker' ? { last_stage: null } : {}) }
    const rows = condition === 'duplicate child' ? [changed, changed] : [changed]
    f.record('jubian_video', { method: 'subtasks', task_id: row.parent_task_id }, condition === 'missing page' ? {} : {
      subtasks: { rows, total: condition === 'wrong total' ? 2 : rows.length,
        complete: true, total_verified: true, has_more: false },
    })
    await expect(f.verify()).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
  },
)

it('accepts an initial output with no later marker when its current and base URL agree', async () => {
  const f = await fixture()
  f.recordHistory()
  f.record('jubian_video', { method: 'subtasks', task_id: f.hd.binding.taskId }, { subtasks: {
    rows: [{ ...f.bodies.hd, last_task_type: null, last_stage: null }], total: 1,
    complete: true, total_verified: true, has_more: false,
  } })
  await expect(f.verify()).resolves.toBeUndefined()
})

it('keeps valid historical evidence when unrelated or unsupported reads arrive', async () => {
  const f = await fixture()
  f.recordHistory()
  for (const [name, args] of [
    ['jubian_video', { method: 'tasks', script_id: scriptId, task_type: 20, parent_result_id: 1, page_num: 2 }],
    ['jubian_video', { method: 'sources' }], ['jubian_media', { method: 'status' }], ['other_tool', { method: 'sources' }],
  ] as const) f.record(name, args, {})
  await expect(f.verify()).resolves.toBeUndefined()
})

it('requires distinct result IDs and local paths in the historical reader', async () => {
  const f = await fixture()
  f.recordHistory()
  expect(f.history.chain(f.owner, { ...f.input, erasure: { ...f.input.erasure, resultId: f.input.original.resultId } })).toBeUndefined()
  expect(f.history.chain(f.owner, { ...f.input, erasure: { ...f.input.erasure, receiptPath: f.input.original.path } })).toBeUndefined()
  expect(f.history.candidates(f.owner, { projectDir: f.root, scriptId, storyboardId,
    taskId: f.original.binding.taskId, episode: 'invalid' }, f.owner.id)).toEqual([])
})

it('rejects a subtask without its required provider identity', async () => {
  const f = await fixture()
  f.recordHistory()
  f.record('jubian_video', { method: 'subtasks', task_id: f.erased.binding.taskId }, { subtasks: {
    rows: [{}], total: 1, complete: true, total_verified: true, has_more: false,
  } })
  await expect(f.verify()).rejects.toThrow('SOURCE_ERASE_UPSCALE_EVIDENCE')
})

it.each(['original base', 'erase task', 'erase base', 'HD task', 'HD base', 'downloads',
  'original stage', 'erase stage', 'HD stage', 'episode identity'] as const)(
  'does not discover a historical candidate missing a matching %s', async (condition) => {
    const f = await fixture()
    const initial = f.bodies.original.versions[0], erased = f.bodies.erased.versions[0], hd = f.bodies.hd.versions[0]
    if (initial === undefined || erased === undefined || hd === undefined) throw Error('Fixture initial versions must exist')
    if (condition === 'original stage') { initial.task_type = 20; initial.stage = 'upscale' }
    if (condition === 'erase stage') { erased.task_type = 1; erased.stage = 'generate' }
    if (condition === 'HD stage') {
      hd.task_type = 1; hd.stage = 'generate'
      f.bodies.hd.last_task_type = 1
      f.bodies.hd.last_stage = 'generate'
    }
    if (condition === 'episode identity') f.bodies.hdTask.episode_id++
    f.recordHistory({ noDownload: condition === 'downloads' })
    const target = condition.startsWith('original') ? f.original : condition.startsWith('erase') ? f.erased : f.hd
    if (condition.endsWith('base')) f.record('jubian_video', { method: 'subtasks', task_id: target.binding.taskId }, {
      subtasks: { rows: [], total: 0, complete: true, total_verified: true, has_more: false },
    })
    if (condition.endsWith('task')) f.record('jubian_video', { method: 'task', task_id: target.binding.taskId }, {})
    expect(f.history.candidates(f.owner, { projectDir: f.root, scriptId, storyboardId,
      taskId: f.original.binding.taskId, episode: 10 }, f.owner.id)).toEqual([])
  },
)

it('reports bounded discovery as incomplete when many valid local download alternatives exceed the candidate limit', async () => {
  const f = await fixture()
  f.recordHistory()
  for (let index = 0; index < 33; index++) {
    const requested = join(f.root, `original-${String(index)}.bin`), path = join(f.root, `original-${String(index)}.mp4`)
    const receipt = `${requested}.jubian-video-${f.original.binding.urlSha256.slice(0, 16)}.json`
    const result = { ...f.original.result, path, download_receipt_path: receipt }
    await writeFile(path, 'original')
    await writeFile(receipt, JSON.stringify({ version: 1, ...result }))
    f.record('jubian_media', { method: 'download', media_kind: 'video', media_url: f.original.url, output_path: requested,
      resume: true }, result)
  }
  expect(f.history.candidates(f.owner, { projectDir: f.root, scriptId, storyboardId,
    taskId: f.original.binding.taskId, episode: 10 }, f.owner.id)).toBeUndefined()
  await expect(f.lookup()).resolves.toEqual({ status: 'incomplete' })
})
