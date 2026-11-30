import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import * as nodeFs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { BASIS, beijingTime, scanProgress, TOS_RECORD, tosEpisodes } from '../src/host/progress.js'
import { fakeContext } from './fake-ctx.js'

// Muse: drama_progress (feedback a36e28b1, 01d2b33d). Every drama here is a temporary folder.
const NOW = Date.parse('2026-11-30T02:00:00Z')
const SCRIPT = '# 第1集\n\n1-1 夜 内 客厅\n\n人物：林夏\n\n林夏：（推门）我回来了，这一次不会再走。\n'
const pad = n => String(n).padStart(4, '0')

function team() {
  const root = mkdtempSync(join(tmpdir(), 'ds-bot-progress-'))
  const put = (path, data) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), data)
  }
  return { root, put, stop: () => rmSync(root, { recursive: true, force: true, maxRetries: 5 }) }
}

// One episode with every step done: source video, raw result, script, Word file, review note.
function episode(put, drama, n, { source = true, raw = true, script = true, word = true, qa = true } = {}) {
  if (source) put(`${drama}/原片/${pad(n)}.mp4`, 'video')
  if (raw) put(`${drama}/transcript/raw/${pad(n)}-v1.json`, JSON.stringify([{ text: '我回来了' }]))
  if (script) put(`${drama}/episodes/第${n}集.md`, SCRIPT)
  if (word) put(`${drama}/final/第${n}集.docx`, 'PK\u0003\u0004docx')
  if (qa) put(`${drama}/qa/第${n}集-待核.md`, '无')
}

test('counts each step per drama, takes TOS-moved videos as present, and adds the backlog up across the team', async () => {
  const { root, put, stop } = team()
  try {
    const a = '转写生产/迷雾迷饺-7653082592249400382'
    for (const n of [1, 2, 3]) episode(put, a, n)
    episode(put, a, 4, { source: false, script: false, word: false, qa: false })
    episode(put, a, 5, { source: false, script: false, word: false, qa: false })
    const prefix = 'download-video-date/hongguo/20261130/7653082592249400382/video/'
    put(`${a}/${TOS_RECORD}`, JSON.stringify({ drama: '迷雾迷饺', platform: 'hongguo', work_id: '7653082592249400382', folder: '迷雾迷饺-7653082592249400382',
      bucket_prefix: prefix, moved_at: '2026-11-30T02:25:00+08:00', by: 'raw-to-tos',
      files: [4, 5, 6].map(n => ({ name: `${pad(n)}.mp4`, key: `${prefix}${pad(n)}.mp4`, size: 5, md5: 'm', sha256: 's', mtime: 1 })) }))
    const b = '转写生产/中年何处归'
    episode(put, b, 1)
    episode(put, b, 2, { script: false, word: false })
    put('转写监督/assignments.json', '{}')
    const result = await scanProgress(root, { now: NOW })
    assert.equal(result.state, 'done')
    assert.equal(result.sampled_at, '2026-11-30T10:00:00+08:00')
    assert.deepEqual(result.basis, BASIS)
    assert.deepEqual(result.dramas.map(item => item.path), [b, a])
    const [second, first] = result.dramas
    assert.deepEqual(first, {
      drama: '迷雾迷饺-7653082592249400382', path: a, hongguo_id: '7653082592249400382', episodes_total: 6,
      source: { local: 3, in_tos: 3 },
      raw: { count: 5, missing: '6' }, script: { count: 3, missing: '4–6' }, word: { count: 3, missing: '4–6' }, qa: { count: 3, missing: '4–6' },
      backlog: 2, backlog_episodes: '4–5',
    })
    assert.equal(second.backlog, 1)
    assert.deepEqual(second.script, { count: 1, missing: '2' })
    assert.deepEqual(result.team, { dramas: 2, backlog: 3 })
    assert.equal(result.scan_changes, undefined)
    assert.equal(result.damaged, undefined)
  } finally {
    stop()
  }
})

test('a file moved away during the scan is skipped and listed apart from damage, and the scan finishes', async () => {
  const { root, put, stop } = team()
  try {
    for (const n of [1, 2, 3]) episode(put, '剧', n)
    const moving = join(root, '剧', '原片', '0002.mp4')
    // The video disappears after its folder was listed, as when the TOS move takes it mid-scan.
    const fs = { ...nodeFs, stat: async path => { if (path === moving) unlinkSync(moving); return await nodeFs.stat(path) } }
    const result = await scanProgress(root, { now: NOW, fs })
    assert.deepEqual(result.scan_changes, ['剧/原片/0002.mp4'])
    assert.equal(result.damaged, undefined)
    assert.equal(result.unreadable, undefined)
    assert.deepEqual(result.dramas[0].source, { local: 2, in_tos: 0, missing: '2' })
    assert.equal(result.dramas[0].script.count, 3)
  } finally {
    stop()
  }
})

test('damaged files and read errors are listed apart, and a damaged step does not count as done', async () => {
  const { root, put, stop } = team()
  try {
    episode(put, '剧', 1)
    episode(put, '剧', 2, { word: false })
    put('剧/final/第2集.docx', '这其实是纯文本')
    put('剧/episodes/第3集.md', '太短')
    put('剧/transcript/raw/0003-v1.json', '{ broken')
    put('剧/原片/0003.mp4', 'video')
    episode(put, '剧', 4, { script: false })
    put('剧/episodes/第4集.md', '没有场次标题的一大段文字，'.repeat(5))
    const locked = join(root, '剧', 'qa', '第1集-待核.md')
    const fs = { ...nodeFs, stat: async path => { if (path === locked) throw Object.assign(new Error('permission denied'), { code: 'EACCES' }); return await nodeFs.stat(path) } }
    const result = await scanProgress(root, { now: NOW, fs })
    assert.deepEqual(result.damaged.map(item => item.path).sort(), ['剧/episodes/第3集.md', '剧/episodes/第4集.md', '剧/final/第2集.docx', '剧/transcript/raw/0003-v1.json'])
    assert.deepEqual(result.unreadable.map(item => [item.path, item.code]), [['剧/qa/第1集-待核.md', 'EACCES']])
    const [drama] = result.dramas
    assert.deepEqual(drama.word, { count: 2, missing: '2–3' })
    assert.deepEqual(drama.script, { count: 2, missing: '3–4' })
    assert.deepEqual(drama.raw, { count: 3, missing: '3' })
    assert.equal(drama.backlog, 1)
    assert.equal(result.scan_changes, undefined)
  } finally {
    stop()
  }
})

test('one drama folder, a name filter, per-episode rows, and an inferred total without any source video', async () => {
  const { root, put, stop } = team()
  try {
    episode(put, 'a/甲剧', 1)
    episode(put, 'a/乙剧', 1, { source: false })
    episode(put, 'a/乙剧', 2, { source: false, script: false })
    const one = await scanProgress(join(root, 'a', '乙剧'), { now: NOW, episodes: true })
    assert.equal(one.dramas.length, 1)
    assert.equal(one.dramas[0].path, '.')
    assert.equal(one.dramas[0].total_inferred, true)
    assert.deepEqual(one.dramas[0].episodes, [
      { n: 1, source: 'missing', raw: true, script: true, word: true, qa: true },
      { n: 2, source: 'missing', raw: true, script: false, word: true, qa: true },
    ])
    const filtered = await scanProgress(root, { now: NOW, drama: '甲' })
    assert.deepEqual(filtered.dramas.map(item => item.drama), ['甲剧'])
    const refused = await scanProgress(join(root, 'nowhere'), { now: NOW })
    assert.equal(refused.state, 'refused')
  } finally {
    stop()
  }
})

test('the TOS record gives moved episodes by file name and missing-before-move episodes, and the drama id', async () => {
  const read = tosEpisodes({ work_id: '7653082592249400382', files: [{ name: '0001.mp4', key: 'k/video/0001.mp4' }, { key: 'k/video/0002.mp4' }],
    missing_before_move: { episodes: [3, 4], count: 2, reason: '挪之前就没有', noted_at: '2026-11-30T03:00:00+08:00' } })
  assert.deepEqual([...read.moved].sort(), [1, 2])
  assert.deepEqual([...read.missing].sort(), [3, 4])
  assert.equal(read.workId, '7653082592249400382')
  assert.equal(tosEpisodes({ moved: [] }), undefined)
  const { root, put, stop } = team()
  try {
    episode(put, '盛夏芬德拉', 1, { source: false })
    put(`盛夏芬德拉/${TOS_RECORD}`, JSON.stringify({ work_id: '7600000000000000001', files: [{ name: '0001.mp4' }, { name: '0002.mp4' }], missing_before_move: { episodes: [3], count: 1 } }))
    put('坏清单/原片/0001.mp4', 'video')
    put(`坏清单/${TOS_RECORD}`, '{ not json')
    put('没有列表/原片/0001.mp4', 'video')
    put(`没有列表/${TOS_RECORD}`, '{}')
    const result = await scanProgress(root, { now: NOW })
    const summer = result.dramas.find(item => item.drama === '盛夏芬德拉')
    assert.equal(summer.hongguo_id, '7600000000000000001')
    assert.deepEqual(summer.source, { local: 0, in_tos: 2, missing: '3' })
    assert.deepEqual(result.damaged.map(item => item.path).sort(), [`坏清单/${TOS_RECORD}`, `没有列表/${TOS_RECORD}`])
  } finally {
    stop()
  }
  assert.equal(beijingTime(Date.parse('2026-11-30T16:30:00Z')), '2026-12-01T00:30:00+08:00')
})

test('every Bot gets drama_progress, which reads the team folder by default', async () => {
  const { root, put, stop } = team()
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-progress-home-'))
  const ctx = fakeContext()
  try {
    episode(put, '转写生产/剧', 1)
    writeFileSync(join(home, 'state.json'), JSON.stringify({
      version: 1, workspaceId: 'w1', mainBotIds: ['a'], agents: {}, exchanges: [], exchangeTurns: {}, questions: {}, views: {}, prefs: {}, revision: 0, rooms: {},
      bots: { a: { id: 'a', name: 'Muse', role: 'Boss', sessionId: 'a', createdAt: 1 } },
    }))
    Object.assign(ctx, {
      workspaceRegistry: { get: id => (id === 'w1' ? { id, path: root } : undefined), resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
      sessionController: { create: async () => ({ sessionId: 's1' }), resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup() {} } }), selectModel: async () => {} },
      sessionTitle: { rename: async () => {} }, sessions: { flush: async () => {} }, provide: () => () => {},
    })
    const rt = createRuntime(ctx, { home })
    await rt.load()
    rt.progressNow = () => NOW
    const tool = rt.teamTools.find(def => def.name === 'drama_progress')
    assert.ok(tool, 'drama_progress is a team tool with no setting turned on')
    const exec = cwd => ({ agent: { id: 'a', session: { id: 'a', header: cwd === undefined ? {} : { cwd } } } })
    const result = JSON.parse(await tool.execute({}, exec()))
    assert.deepEqual(result.dramas.map(item => item.path), ['转写生产/剧'])
    assert.equal(result.directory, root)
    const relative = JSON.parse(await tool.execute({ directory: '剧' }, exec(join(root, '转写生产'))))
    assert.equal(relative.dramas[0].path, '.')
    assert.equal(JSON.parse(await tool.execute({ directory: '剧' }, exec())).state, 'refused')
  } finally {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
    stop()
  }
})

test('raw counts by the JSON result only, and a zero-padded script name is the same episode', async () => {
  const { root, put, stop } = team()
  try {
    episode(put, '剧', 1, { raw: false, script: false })
    put('剧/transcript/raw/0001-v1.srt', '1\n00:00:01,000 --> 00:00:02,000\n我回来了\n')
    put('剧/episodes/第001集.md', SCRIPT)
    episode(put, '剧', 2, { raw: false })
    put('剧/transcript/raw/0002-v1.json', '')
    put('剧/transcript/raw/0002-v2.json', JSON.stringify([{ text: '好' }]))
    const [drama] = (await scanProgress(root, { now: NOW })).dramas
    assert.deepEqual(drama.raw, { count: 1, missing: '1' })
    assert.deepEqual(drama.script, { count: 2 })
  } finally {
    stop()
  }
})
