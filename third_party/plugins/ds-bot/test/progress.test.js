import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import * as nodeFs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { BASIS, beijingTime, episodeName, scanProgress, TOS_RECORD, tosEpisodes } from '../src/host/progress.js'
import { fakeContext } from './fake-ctx.js'

// Muse: drama_progress (feedback a36e28b1, 01d2b33d, ab93c288). Every drama here is a temporary folder.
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
      drama: '迷雾迷饺-7653082592249400382', path: a, folder: join(root, a), location: root, hongguo_id: '7653082592249400382', episodes_total: 6,
      source: { local: 3, in_tos: 3, patterns: { '原片/NNNN.mp4': 3 } },
      raw: { count: 5, missing: '6', patterns: { 'transcript/raw/NNNN-vK.json': 5 } },
      script: { count: 3, missing: '4–6', patterns: { 'episodes/第N集.md': 3 } },
      word: { count: 3, missing: '4–6', patterns: { 'final/第N集.docx': 3 } },
      qa: { count: 3, missing: '4–6', patterns: { 'qa/第N集-待核.md': 3 } },
      backlog: 2, backlog_episodes: '4–5',
    })
    assert.equal(second.backlog, 1)
    assert.deepEqual(second.script, { count: 1, missing: '2', patterns: { 'episodes/第N集.md': 1 } })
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
    assert.deepEqual(result.dramas[0].source, { local: 2, in_tos: 0, missing: '2', patterns: { '原片/NNNN.mp4': 2 } })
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
    assert.deepEqual(drama.word, { count: 2, missing: '2–3', patterns: { 'final/第N集.docx': 2 } })
    assert.deepEqual(drama.script, { count: 2, missing: '3–4', patterns: { 'episodes/第N集.md': 2 } })
    assert.deepEqual(drama.raw, { count: 3, missing: '3', patterns: { 'transcript/raw/NNNN-vK.json': 3 } })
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
      { n: 1, source: 'missing', raw: 'transcript/raw/NNNN-vK.json', script: 'episodes/第N集.md', word: 'final/第N集.docx', qa: 'qa/第N集-待核.md' },
      { n: 2, source: 'missing', raw: 'transcript/raw/NNNN-vK.json', script: false, word: 'final/第N集.docx', qa: 'qa/第N集-待核.md' },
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

test('every Bot gets drama_progress, which reads the team folder and the Bots\' own folders by default', async () => {
  const { root, put, stop } = team()
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-progress-home-'))
  const ctx = fakeContext()
  try {
    episode(put, '转写生产/剧', 1)
    writeFileSync(join(home, 'state.json'), JSON.stringify({
      version: 1, workspaceId: 'w1', mainBotIds: ['a'], agents: {}, exchanges: [], exchangeTurns: {}, questions: {}, views: {}, prefs: {}, revision: 0, rooms: {},
      bots: { a: { id: 'a', name: 'Muse', role: 'Boss', sessionId: 'a', createdAt: 1, workDir: join(home, 'botwork') } },
    }))
    // A copy of the same drama in the Bot's own folder.
    mkdirSync(join(home, 'botwork', '剧', 'episodes'), { recursive: true })
    writeFileSync(join(home, 'botwork', '剧', 'episodes', '第2集.md'), SCRIPT)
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
    assert.deepEqual(result.dramas.map(item => item.path), ['转写生产/剧', join(home, 'botwork', '剧')])
    assert.deepEqual(result.same_drama.map(group => group.copies.map(copy => copy.script)), [[1, 1]])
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
    assert.deepEqual(drama.raw, { count: 1, missing: '1', patterns: { 'transcript/raw/NNNN-vK.json': 1 } })
    assert.deepEqual(drama.script, { count: 2, patterns: { 'episodes/第N集.md': 2 } })
  } finally {
    stop()
  }
})

test('episode names: 第N集, 000N, merged ranges and whole-drama files, with title prefixes and step tails', () => {
  assert.deepEqual(episodeName('第003集'), { from: 3, to: 3, form: '第N集' })
  assert.deepEqual(episodeName('0007'), { from: 7, to: 7, form: 'NNNN' })
  assert.deepEqual(episodeName('0007-v2', '(?:-v\\d+)?'), { from: 7, to: 7, form: 'NNNN-vK' })
  assert.deepEqual(episodeName('第1-5集'), { from: 1, to: 5, form: '第N-M集' })
  assert.deepEqual(episodeName('第6至10集'), { from: 6, to: 10, form: '第N-M集' })
  assert.deepEqual(episodeName('穿越80，我居然是大力士-全1-150集'), { from: 1, to: 150, form: '剧名-全N-M集' })
  assert.deepEqual(episodeName('我好心收留亲戚之后-全82集'), { from: 1, to: 82, form: '剧名-全N集' })
  assert.deepEqual(episodeName('被遗落的人生-全49集-r2', '(?:-全剧)?(?:-[vr]\\d+)?'), { from: 1, to: 49, form: '剧名-全N集-rK' })
  assert.deepEqual(episodeName('第3集-待核', '-待核'), { from: 3, to: 3, form: '第N集-待核' })
  assert.deepEqual(episodeName('请君入我怀-全62集-20261128', '(?:-全剧)?(?:-[vr]\\d+)?(?:-\\d{8})?'), { from: 1, to: 62, form: '剧名-全N集-YYYYMMDD' })
  assert.deepEqual(episodeName('0042-clean-v1', '(?:-[a-z]+)?(?:-v\\d+)?'), { from: 42, to: 42, form: 'NNNN-clean-vK' })
  for (const [stem, tail] of [['_旧版-3', ''], ['第3集-审看', '-待核'], ['第5-3集', ''], ['第3集-旧', ''], ['人物表', ''], ['0000', '']]) {
    assert.equal(episodeName(stem, tail), undefined, stem)
  }
})

test('other names count as named differently, not missing, and each row says which name it matched', async () => {
  const { root, put, stop } = team()
  try {
    const d = '转写生产/换嫁憨夫-7710559026441899033'
    // Episode 1–3 under other names, 4 under the standard names, 5 has only its video, in a patch download folder.
    put(`${d}/hongguo-abc/换嫁憨夫-7710559026441899033/0001.mp4`, 'video')
    put(`${d}/原片/第2集.mp4`, 'video')
    put(`${d}/原片/0003/clip.mp4`, 'video')
    put(`${d}/raw/0001-v1.json`, '[]')
    put(`${d}/transcript/raw/0002.json`, '[]')
    put(`${d}/transcript/raw/0003/第一版.json`, '[]')
    put(`${d}/transcript/raw/0003-ocr.json`, '[]')
    put(`${d}/episodes/0001.md`, SCRIPT)
    put(`${d}/第2集.md`, SCRIPT)
    put(`${d}/episodes/第3集/正文.md`, SCRIPT)
    put(`${d}/final/第1-3集.docx`, 'PK\u0003\u0004docx')
    put(`${d}/final/第3集-旧.docx`, 'PK\u0003\u0004docx')
    put(`${d}/final/_旧版/第5集.docx`, 'PK\u0003\u0004docx')
    put(`${d}/qa/0001-待核.md`, '无')
    put(`${d}/qa/第2-3集-待核.md`, '无')
    put(`${d}/qa/第2集-审看.md`, '无')
    episode(put, d, 4)
    put(`${d}/补片/hongguo-def/换嫁憨夫/0005.mp4`, 'video')
    put(`${d}/原片/hongguo-abc/download-manifest.json`, '{}')
    const result = await scanProgress(root, { now: NOW, episodes: true })
    const [drama] = result.dramas
    assert.equal(drama.episodes_total, 5)
    assert.deepEqual(drama.source, { local: 5, in_tos: 0, named_differently: '1–3、5',
      patterns: { '原片/NNNN.mp4': 1, 'hongguo-*/*/NNNN.mp4': 1, '原片/第N集.mp4': 1, '原片/NNNN/*.mp4': 1, '补片/*/*/NNNN.mp4': 1 } })
    assert.deepEqual(drama.raw, { count: 4, missing: '5', named_differently: '1–3',
      patterns: { 'transcript/raw/NNNN-vK.json': 1, 'raw/NNNN-vK.json': 1, 'transcript/raw/NNNN.json': 1, 'transcript/raw/NNNN/*.json': 1 } })
    assert.deepEqual(drama.script, { count: 4, missing: '5', named_differently: '1–3',
      patterns: { 'episodes/第N集.md': 1, 'episodes/NNNN.md': 1, '第N集.md': 1, 'episodes/第N集/*.md': 1 } })
    assert.deepEqual(drama.word, { count: 4, missing: '5', named_differently: '1–3',
      patterns: { 'final/第N集.docx': 1, 'final/第N-M集.docx': 3 }, unrecognized: { count: 1, names: [`${d}/final/第3集-旧.docx`] } })
    assert.deepEqual(drama.qa, { count: 4, missing: '5', named_differently: '1–3',
      patterns: { 'qa/第N集-待核.md': 1, 'qa/NNNN-待核.md': 1, 'qa/第N-M集-待核.md': 2 } })
    assert.equal(drama.backlog, 0)
    assert.deepEqual(drama.episodes[0], { n: 1, source: 'hongguo-*/*/NNNN.mp4', raw: 'raw/NNNN-vK.json', script: 'episodes/NNNN.md', word: 'final/第N-M集.docx', qa: 'qa/NNNN-待核.md' })
    assert.deepEqual(drama.episodes[4], { n: 5, source: '补片/*/*/NNNN.mp4', raw: false, script: false, word: false, qa: false })
    assert.equal(result.damaged, undefined)
  } finally {
    stop()
  }
})

test('a broken merged file is damaged once, and a standard file of the same episode wins over it', async () => {
  const { root, put, stop } = team()
  try {
    episode(put, '剧', 1)
    episode(put, '剧', 2, { word: false })
    put('剧/final/第1-2集.docx', '纯文本')
    const result = await scanProgress(root, { now: NOW })
    assert.deepEqual(result.damaged, [{ path: '剧/final/第1-2集.docx', reason: 'Word 文件不是 docx（不以 PK 开头）' }])
    assert.deepEqual(result.dramas[0].word, { count: 1, missing: '2', patterns: { 'final/第N集.docx': 1 } })
  } finally {
    stop()
  }
})

test('a drama copied into another workspace is listed with its folder, grouped with the team copy, and its duplicate videos are sized', async () => {
  const { root, put, stop } = team()
  try {
    const t = '转写生产/妻子的三个闺蜜都离婚了-7710161887211883545'
    for (const n of [1, 2, 3]) {
      put(`${t}/原片/${pad(n)}.mp4`, 'v'.repeat(1000))
      put(`${t}/源片/hongguo-abc/妻子的三个闺蜜都离婚了-7710161887211883545/${pad(n)}.mp4`, 'v'.repeat(1000))
    }
    const bot = 'home/bot/workspace'
    for (const n of [1, 2]) episode(put, `${bot}/妻子的三个闺蜜都离婚了`, n, { source: false })
    episode(put, `${bot}/妻子的三个闺蜜都离婚了`, 3, { source: false, script: false })
    put(`${bot}/妻子的三个闺蜜都离婚了/原片/0001.mp4`, 'v'.repeat(2048))
    episode(put, `${bot}/国师篇-评审`, 1)
    const teamRoot = join(root, '转写生产')
    const others = [join(root, bot), join(root, 'nowhere'), teamRoot]
    const result = await scanProgress(teamRoot, { now: NOW, others, allOthers: true })
    assert.deepEqual(result.other_locations, [join(root, bot), join(root, 'nowhere')])
    assert.deepEqual(result.dramas.map(item => [item.folder, item.location]), [
      [join(root, t), teamRoot],
      [join(root, bot, '国师篇-评审'), join(root, bot)],
      [join(root, bot, '妻子的三个闺蜜都离婚了'), join(root, bot)],
    ])
    assert.equal(result.dramas[2].path, join(root, bot, '妻子的三个闺蜜都离婚了'))
    assert.deepEqual(result.dramas[0].source.duplicates, { episodes: '1–3', files: 3, bytes: 3000, size: '3 KB' })
    assert.deepEqual(result.same_drama, [{
      drama: '妻子的三个闺蜜都离婚了', hongguo_id: '7710161887211883545',
      copies: [
        { folder: join(root, t), episodes_total: 3, source_local: 3, raw: 0, script: 0, word: 0 },
        { folder: join(root, bot, '妻子的三个闺蜜都离婚了'), episodes_total: 1, source_local: 1, raw: 3, script: 2, word: 3 },
      ],
      backlog: 1,
      duplicate_originals: { episodes: '1–3', files: 4, bytes: 5048, size: '5 KB' },
    }])
    assert.deepEqual(result.team, { dramas: 2, folders: 3, backlog: 1, duplicate_originals: { files: 4, bytes: 5048, size: '5 KB' } })
    // Given one drama folder, only other copies of that drama come along.
    const one = await scanProgress(join(root, t), { now: NOW, others })
    assert.deepEqual(one.dramas.map(item => item.drama), ['妻子的三个闺蜜都离婚了-7710161887211883545', '妻子的三个闺蜜都离婚了'])
    assert.equal(one.dramas[0].path, '.')
  } finally {
    stop()
  }
})
