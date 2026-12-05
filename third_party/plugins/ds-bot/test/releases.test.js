import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { scanProgress } from '../src/host/progress.js'
import { dramaOf, episodeOf, episodeText, parseEpisodes, sameDrama, slipSigners } from '../src/host/releases.js'
import { fakeContext } from './fake-ctx.js'

// Muse: transcription releases. Nothing here reaches a real gateway or desk.
const UUID = '5b6f2a4e-8c3d-4e1a-9f70-2d6c1b0a7e11'
const TYPED = [{ role: 'user', source: { kind: 'user', rpcId: UUID }, content: [] }]
const SCHEDULED = [{ role: 'user', source: { kind: 'schedule' }, content: [] }]

async function start({ mode, store, service, prefs = {}, readOnly = false, slip = '签发：主编1（主理人授权）｜收件：**转写7**\n照发：主编1\n' } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-releases-'))
  const team = join(home, 'team')
  const drama = join(team, '转写生产', '迷雾迷饺')
  mkdirSync(join(drama, '原片'), { recursive: true })
  if (slip !== null) writeFileSync(join(team, '转写生产', '放行条-20261130-28-迷雾迷饺-1-12.md'), slip)
  writeFileSync(join(home, 'state.json'), JSON.stringify({
    version: 1, workspaceId: 'w1', mainBotIds: ['a'], agents: {}, exchanges: [], exchangeTurns: {}, questions: {}, views: {}, prefs, revision: 0, rooms: {},
    bots: {
      a: { id: 'a', name: 'Muse', role: 'Boss', sessionId: 'a', createdAt: 1 },
      b: { id: 'b', name: '转写7', role: 'Transcriber', sessionId: 'b', createdAt: 2 },
      c: { id: 'c', name: '主编1', role: 'Editor', sessionId: 'c', createdAt: 3 },
    },
  }))
  if (readOnly) writeFileSync(join(home, 'state.lock'), JSON.stringify({ host: 'release-test-other-host', token: 'fixture' }))
  let now = Date.parse('2026-11-30T02:00:00Z')
  const boot = async () => {
    const ctx = fakeContext(), provided = {}
    Object.assign(ctx, {
      workspaceRegistry: { get: id => (id === 'w1' ? { id, path: team } : undefined), resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
      sessionController: { create: async () => ({ sessionId: 's1' }), resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup() {} } }), selectModel: async () => {} },
      sessionTitle: { rename: async () => {} }, sessions: { flush: async () => {} },
      provide: (name, value) => { provided[name] = value; return () => { delete provided[name] } },
    })
    const get = ctx.get
    ctx.get = name => (name === 'museReleaseStore' ? service : get?.call(ctx, name))
    const rt = createRuntime(ctx, { home, ...(mode === undefined ? {} : { transcribeRelease: mode }), ...(store === undefined ? {} : { transcribeReleaseStore: store }) })
    await rt.load()
    rt.releaseNow = () => now
    const exec = (id, messages = SCHEDULED, extra = {}) => ({ agent: { id, session: { id, header: { cwd: drama }, deriveMessages: () => messages } }, callId: 'call-1', ...extra })
    const tool = rt.teamTools.find(def => def.name === 'transcribe_release')
    const run = async (args, id, messages) => JSON.parse(await tool.execute(args, exec(id, messages)))
    const check = (id, episodes, messages, project = drama) => provided.museTranscribeRelease.check({ exec: exec(id, messages), project, inputs: episodes.map(n => join(project, '原片', `${String(n).padStart(4, '0')}.mp4`)) })
    return { ctx, rt, run, check, exec }
  }
  let active = await boot()
  const restart = async () => {
    await active.ctx.dispose()
    active = await boot()
    return active
  }
  const records = () => readFileSync(join(home, 'transcribe-releases.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  return { ...active, drama, records, restart, advance: ms => { now += ms }, stop: async () => { await active.ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) } }
}

test('episodes parse from ranges and lists, and media files name their episode by the last number', () => {
  assert.deepEqual(parseEpisodes('1-12,15'), [[1, 12], [15, 15]])
  assert.deepEqual(parseEpisodes('16–20、21-25'), [[16, 25]])
  assert.equal(parseEpisodes('全部'), 'all')
  assert.throws(() => parseEpisodes('第一集'), /numbers or ranges/)
  assert.throws(() => parseEpisodes('9-3'), /empty/)
  assert.equal(episodeOf('/x/原片/0007.mp4'), 7)
  assert.equal(episodeOf('第12集.mp4'), 12)
  assert.equal(episodeOf('clip.mp4'), undefined)
  assert.equal(episodeText([1, 2, 3, 7, 9, 10]), '1–3、7、9–10')
  assert.deepEqual(slipSigners('签发：主编1（主理人）｜照发：**编剧组**\n签发: 主编1'), ['主编1', '编剧组'])
})

test('with the default mode off, nothing is checked, nothing is recorded, and no Bot is offered the tool', async (t) => {
  const { rt, check, stop } = await start()
  t.after(stop)
  assert.deepEqual(await check('b', [3]), { go: true, releases: {} })
  assert.equal(rt.teamTools.some(def => def.name === 'transcribe_release'), false)
})

test('enforced, an unreleased start is refused with who can release; a grant lets it go and names the release; a revocation stops it again', async (t) => {
  const { run, check, records, stop } = await start({ mode: 'enforce' })
  t.after(stop)
  const refused = await check('b', [3, 4])
  assert.equal(refused.go, false)
  assert.match(refused.reason, /《迷雾迷饺》第 3–4 集没有转写放行；请找 Muse、主编1 或主理人，用 transcribe_release 放行/)
  // The list started as the Main Bot and the slip's signer, and was saved for the owner to change.
  assert.deepEqual((await run({ action: 'settings' }, 'b')).releasers, ['Muse', '主编1'])
  // 转写7 is named on the slip as the receiver, not a signer: it may not release.
  assert.equal((await run({ action: 'grant', project: '.', episodes: '1-12' }, 'b')).state, 'refused')
  const granted = await run({ action: 'grant', project: '.', episodes: '1-12', note: '#28 照发' }, 'c')
  assert.equal(granted.state, 'done')
  assert.equal(granted.granted.by, '主编1')
  assert.equal(granted.granted.episodes, '1–12')
  const id = granted.granted.id
  const allowed = await check('b', [3])
  assert.equal(allowed.go, true)
  assert.deepEqual(Object.values(allowed.releases), [id])
  assert.equal((await check('b', [13])).go, false)
  const revoked = await run({ action: 'revoke', id }, 'c')
  assert.equal(revoked.state, 'done')
  const again = await check('b', [3])
  assert.equal(again.go, false)
  assert.match(again.reason, new RegExp(`${id} 已被 主编1 于 2026-11-30T10:00:00\\+08:00 撤回`))
  assert.equal((await run({ action: 'revoke', id }, 'c')).state, 'refused')
  const rows = records()
  assert.deepEqual(rows.map(row => row.action), ['grant', 'revoke'])
  assert.equal(rows[0].by.botId, 'c')
  assert.equal(rows[0].at, '2026-11-30T10:00:00+08:00')
})

test('a subagent speaks for its Bot, and a grant that starts later counts only from then', async (t) => {
  const { rt, run, check, advance, stop } = await start({ mode: 'enforce' })
  t.after(stop)
  await run({ action: 'grant', project: '.', episodes: 'all', from: '2026-11-30T11:00+08:00' }, 'c')
  const waiting = await check('b', [1])
  assert.equal(waiting.go, false)
  assert.match(waiting.reason, /要到 2026-11-30T11:00:00\+08:00 才生效/)
  advance(3_600_000)
  assert.equal((await check('b', [1])).go, true)
  rt.resolveAgent = async id => ({ session: { header: id === 'child' ? { parentSession: 'b' } : {} } })
  const decision = await rt.transcribeRelease.checkTranscription({ exec: { agent: { id: 'grandchild', session: { id: 'grandchild', header: { origin: 'subagent', parentSession: 'child' }, deriveMessages: () => [] } } }, project: '/nowhere', inputs: ['/nowhere/0001.mp4'] })
  assert.equal(decision.go, false)
})

test('the person typing in Muse always releases: their own turn starts, stamped owner, and only they change the settings', async (t) => {
  const { run, check, stop } = await start({ mode: 'enforce' })
  t.after(stop)
  const own = await check('b', [5], TYPED)
  assert.equal(own.go, true)
  assert.deepEqual(Object.values(own.releases), ['owner'])
  assert.equal((await run({ action: 'settings', mode: 'warn' }, 'a')).state, 'refused')
  assert.equal((await run({ action: 'settings', releasers: ['主编9'] }, 'a', TYPED)).state, 'refused')
  const changed = await run({ action: 'settings', mode: 'warn', releasers: ['主编1'] }, 'a', TYPED)
  assert.deepEqual([changed.mode, changed.releasers], ['warn', ['主编1']])
  const granted = await run({ action: 'grant', project: '.', episodes: '7' }, 'b', TYPED)
  assert.deepEqual([granted.state, granted.granted.by], ['done', '主理人'])
})

test('warned, an unreleased start goes ahead and is recorded for the list', async (t) => {
  const { run, check, stop } = await start({ mode: 'warn' })
  t.after(stop)
  const decision = await check('b', [9])
  assert.deepEqual([decision.go, decision.releases], [true, {}])
  const listed = await run({ action: 'list', project: '.' }, 'b')
  assert.equal(listed.unreleased_owed.length, 1)
  assert.equal(listed.unreleased_owed[0].episodes, '9')
  assert.equal(listed.unreleased_owed[0].by, '转写7')
  assert.deepEqual(listed.unreleased_resolved, [])
  assert.match(listed.sampled_at, /^2026-11-30T10:00:00\+08:00$/)
})

test('the desk\'s publish needs a publish release for its work id', async (t) => {
  const { rt, run, exec, stop } = await start({ mode: 'enforce' })
  t.after(stop)
  const publish = exec('b', SCHEDULED, { name: 'mcp__desk__drama_publish', arguments: { work_id: 'hongguo:7653082592249400382' } })
  assert.match(await rt.transcribeRelease.checkPublish(publish), /作品 hongguo:7653082592249400382 没有上架放行/)
  assert.equal((await run({ action: 'grant', scope: 'publish' }, 'c')).state, 'refused')
  assert.equal((await run({ action: 'grant', scope: 'publish', work_id: '7653082592249400382' }, 'c')).state, 'done')
  assert.equal(await rt.transcribeRelease.checkPublish(publish), undefined)
})

test('without slips, the list starts as the Main Bots', async (t) => {
  const { run, stop } = await start({ mode: 'enforce', slip: null })
  t.after(stop)
  assert.deepEqual((await run({ action: 'settings' }, 'b')).releasers, ['Muse'])
})

test('an unknown mode in the Host config fails at load', async () => {
  await assert.rejects(start({ mode: 'sometimes' }), /transcribeRelease must be one of off, warn, enforce/)
})

test('with the store set to service, the Host\'s store keeps the record and its own id and time are what the tool reports', async (t) => {
  const rows = []
  const service = {
    list: async () => rows.map(row => ({ ...row })),
    append: async row => { const kept = { ...row, id: `console-${rows.length + 1}`, at: '2026-11-30T10:00:05+08:00' }; rows.push(kept); return kept },
  }
  const { run, check, stop } = await start({ mode: 'enforce', store: 'service', service })
  t.after(stop)
  const granted = await run({ action: 'grant', project: '.', episodes: '1-3' }, 'c')
  assert.deepEqual([granted.granted.id, granted.granted.at], ['console-1', '2026-11-30T10:00:05+08:00'])
  assert.deepEqual(Object.values((await check('b', [2])).releases), ['console-1'])
  assert.equal(rows.length, 1)
})

test('with the store set to service and none provided, release calls fail with that reason and nothing is written elsewhere', async (t) => {
  const { rt, check, exec, stop } = await start({ mode: 'enforce', store: 'service' })
  t.after(stop)
  await assert.rejects(check('b', [2]), /没有连上管理台的放行记录服务/)
  const publish = exec('b', SCHEDULED, { name: 'mcp__desk__drama_publish', arguments: { work_id: 'hongguo:1' } })
  await assert.rejects(rt.transcribeRelease.checkPublish(publish), /museReleaseStore/)
})

test('an unknown store in the Host config fails at load', async () => {
  await assert.rejects(start({ mode: 'enforce', store: 'database' }), /transcribeReleaseStore must be one of file, service/)
})

test('the first use of the provided store moves the local rows there once, ids unchanged, and the file is not written after', async (t) => {
  const rows = []
  const service = {
    list: async () => rows.map(row => ({ ...row })),
    append: async (row) => {
      const kept = rows.find(found => found.id === row.id)
      if (kept !== undefined) return kept
      rows.push({ ...row, seq: rows.length + 1 })
      return rows.at(-1)
    },
  }
  const local = await start({ mode: 'enforce' })
  const granted = await local.run({ action: 'grant', project: '.', episodes: '1-12' }, 'c')
  const { rt, drama, run, check, records, stop } = await start({ mode: 'enforce', store: 'service', service })
  t.after(async () => { await stop(); await local.stop() })
  // The second Host reads the first one's file, as the cloud Host reads its own after the switch.
  const { writeFileSync: write, realpathSync } = await import('node:fs')
  write(join(rt.home, 'transcribe-releases.jsonl'), JSON.stringify({ ...local.records()[0], project: realpathSync(drama) }) + '\n')
  assert.deepEqual(Object.values((await check('b', [4])).releases), [granted.granted.id])
  assert.deepEqual(rows.map(row => row.id), [granted.granted.id])
  assert.equal(rt.state.prefs.transcribeRelease.migrated, true)
  await run({ action: 'grant', project: '.', episodes: '13' }, 'c')
  assert.equal(rows.length, 2)
  assert.equal(records().length, 1)
})

test('when the provided store cannot be reached, the call is refused and says nothing was submitted or released', async (t) => {
  const service = { list: async () => { throw Object.assign(new Error('Muse console: unavailable'), { code: 'unavailable' }) }, append: async () => { throw Object.assign(new Error('Muse console: timeout'), { code: 'timeout' }) } }
  const { run, check, stop } = await start({ mode: 'enforce', store: 'service', service })
  t.after(stop)
  await assert.rejects(check('b', [2]), /读取放行记录失败：连不上管理台。这次没有提交，也没有放行/)
  await assert.rejects(run({ action: 'grant', project: '.', episodes: '2' }, 'c'), /读取放行记录失败：连不上管理台。这次没有提交，也没有放行/)
  service.list = async () => []
  await assert.rejects(run({ action: 'grant', project: '.', episodes: '2' }, 'c'), /写入放行记录失败：管理台没有及时回答/)
})

test('a row the store refuses as invalid says so with its reason, not that the console was out of reach', async (t) => {
  const service = { list: async () => [], append: async () => { throw Object.assign(new Error('Muse console: invalid'), { code: 'invalid', reason: 'unknown_field' }) } }
  const { run, stop } = await start({ mode: 'enforce', store: 'service', service })
  t.after(stop)
  await assert.rejects(run({ action: 'grant', project: '.', episodes: '2' }, 'c'), /写入放行记录失败：管理台不收这一笔（unknown_field）/)
})

test('a folder is read as the drama it holds: its Hongguo id and its title', () => {
  assert.deepEqual(dramaOf('/w/转写生产/妻子的三个闺蜜都离婚了-7710161887211883545'), { id: '7710161887211883545', title: '妻子的三个闺蜜都离婚了' })
  assert.deepEqual(dramaOf('/home/bot/workspace/妻子的三个闺蜜都离婚了'), { id: undefined, title: '妻子的三个闺蜜都离婚了' })
  assert.deepEqual(dramaOf('/w/《婚纱还在身上》_7700468605485337662/'), { id: '7700468605485337662', title: '婚纱还在身上' })
  const a = dramaOf('/w/剧A-7710161887211883545'), b = dramaOf('/x/剧A'), c = dramaOf('/w/剧A-7700000000000000001')
  assert.equal(sameDrama(a, b), true)
  assert.equal(sameDrama(a, c), false, 'two series ids that differ are two dramas, whatever the title')
  assert.equal(sameDrama(b, dramaOf('/x/剧B')), false)
  assert.equal(sameDrama(dramaOf('/x/'), dramaOf('/y/')), false)
})

test('enforced, a grant on 转写生产/剧名-编号 lets a Bot working in home/bot/workspace/剧名 submit, and nothing else', async (t) => {
  const { rt, run, exec, stop } = await start({ mode: 'enforce' })
  t.after(stop)
  const root = mkdtempSync(join(tmpdir(), 'ds-bot-layouts-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const desk = join(root, '转写生产', '妻子的三个闺蜜都离婚了-7710161887211883545')
  const workspace = join(root, 'home', 'bot', 'workspace', '妻子的三个闺蜜都离婚了')
  const sameTitleOtherDrama = join(root, '转写生产', '妻子的三个闺蜜都离婚了-7700000000000000001')
  for (const dir of [desk, workspace, sameTitleOtherDrama]) mkdirSync(join(dir, '原片'), { recursive: true })
  const check = (project, n) => rt.transcribeRelease.checkTranscription({ exec: exec('b'), project, inputs: [join(project, '原片', `${String(n).padStart(4, '0')}.mp4`)] })
  const granted = await run({ action: 'grant', project: desk, episodes: '1-50' }, 'c')
  assert.equal(granted.state, 'done', JSON.stringify(granted))
  assert.match(granted.covers, /7710161887211883545/)
  for (const project of [desk, workspace]) {
    const decision = await check(project, 7)
    assert.equal(decision.go, true, project)
    assert.deepEqual(Object.values(decision.releases), [granted.granted.id])
  }
  assert.equal((await check(workspace, 51)).go, false, 'episodes outside the grant stay refused')
  assert.equal((await check(sameTitleOtherDrama, 7)).go, false, 'the same title under another series id is another drama')
  // A grant made on the id-less folder covers the numbered one too.
  const other = join(root, 'home', 'bot', 'workspace', '婚纱还在身上')
  mkdirSync(join(other, '原片'), { recursive: true })
  mkdirSync(join(root, '转写生产', '婚纱还在身上-7700468605485337662', '原片'), { recursive: true })
  await run({ action: 'grant', project: other, episodes: '30' }, 'c')
  assert.equal((await check(join(root, '转写生产', '婚纱还在身上-7700468605485337662'), 30)).go, true)
  // list by either folder shows the same grants
  const listed = await run({ action: 'list', project: workspace }, 'b')
  assert.deepEqual(listed.in_force.map(row => row.id), [granted.granted.id])
})

test('a grant refuses a folder that does not exist and warns when it holds no source video', async (t) => {
  const { run, drama, stop } = await start({ mode: 'enforce' })
  t.after(stop)
  const missing = await run({ action: 'grant', project: join(drama, '..', '没有这部剧'), episodes: '1-5' }, 'c')
  assert.equal(missing.state, 'refused')
  assert.match(missing.reason, /没有这个目录/)
  const bare = join(drama, '..', '空目录剧')
  mkdirSync(bare)
  const warned = await run({ action: 'grant', project: bare, episodes: '1-5' }, 'c')
  assert.equal(warned.state, 'done')
  assert.match(warned.warning, /没有 原片\//)
  const moved = join(drama, '..', '挪走的剧')
  mkdirSync(moved)
  writeFileSync(join(moved, '原片-已移到TOS.json'), '{}')
  assert.equal((await run({ action: 'grant', project: moved, episodes: '1-5' }, 'c')).warning, undefined)
  assert.equal((await run({ action: 'grant', project: drama, episodes: '1-5' }, 'c')).warning, undefined)
})

test('warned, the submitting Bot is told in its result what went ahead without a release', async (t) => {
  const { check, stop } = await start({ mode: 'warn' })
  t.after(stop)
  const decision = await check('b', [9])
  assert.equal(decision.go, true)
  assert.match(decision.notice, /《迷雾迷饺》第 9 集没有转写放行/)
  assert.match(decision.notice, /现在是提醒档：这次照常提交了/)
})

test('an unreleased attempt a later grant covers is listed as resolved by it, kept, and what no grant covers stays owed', async (t) => {
  const { run, check, rt, exec, stop } = await start({ mode: 'warn' })
  t.after(stop)
  await check('b', [9])
  await check('b', [11, 12, 13, 14])
  await rt.transcribeRelease.checkPublish(exec('b', [{ role: 'user', source: { kind: 'schedule' }, content: [] }], { name: 'mcp__desk__drama_publish', arguments: { work_id: 'hongguo:7653082592249400382' } }))
  // Narrowed to the drama folder, the publish attempt (which names no folder) is not listed.
  assert.equal((await run({ action: 'list', project: '.' }, 'b')).unreleased_owed.length, 2)
  assert.equal((await run({ action: 'list', detail: true }, 'b')).unreleased_owed.length, 3)
  const granted = await run({ action: 'grant', project: '.', episodes: '1-12' }, 'c')
  const shelf = await run({ action: 'grant', scope: 'publish', work_id: '7653082592249400382' }, 'c')
  const after = await run({ action: 'list', project: '.' }, 'b')
  const resolved = after.unreleased_resolved.map(row => [row.episodes ?? row.work_id, row.resolved_by])
  assert.deepEqual(resolved.find(([what]) => what === '9'), ['9', [granted.granted.id]])
  assert.deepEqual(after.unreleased_owed.map(row => [row.episodes, row.still_owed_episodes, row.partly_resolved_by]), [['11–14', '13–14', [granted.granted.id]]])
  // The publish attempt has no drama folder of its own; it is resolved by a publish grant for the same work.
  const listAll = await run({ action: 'list', detail: true }, 'b')
  assert.deepEqual(listAll.unreleased_resolved.filter(row => row.scope === 'publish').map(row => row.resolved_by), [[shelf.granted.id]])
  // Nothing is deleted: the attempts are all still in the record.
  assert.equal(listAll.unreleased_owed.length + listAll.unreleased_resolved.length, 3)
})

test('list alone answers one line per drama: what is released, how much is still owed, and the latest grant', async (t) => {
  const { rt, run, exec, stop } = await start({ mode: 'warn' })
  t.after(stop)
  const root = mkdtempSync(join(tmpdir(), 'ds-bot-summary-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const desk = join(root, '转写生产', '妻子的三个闺蜜都离婚了-7710161887211883545')
  const workspace = join(root, 'home', 'bot', 'workspace', '妻子的三个闺蜜都离婚了')
  for (const dir of [desk, workspace]) mkdirSync(join(dir, '原片'), { recursive: true })
  const submit = (project, numbers) => rt.transcribeRelease.checkTranscription({ exec: exec('b'), project, inputs: numbers.map(n => join(project, '原片', `${String(n).padStart(4, '0')}.mp4`)) })
  await submit(workspace, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  const granted = await run({ action: 'grant', project: desk, episodes: '1-5' }, 'c')
  const listed = await run({ action: 'list' }, 'b')
  assert.equal(listed.dramas_total, 1, 'both folders are one drama')
  const line = listed.dramas.find(row => row.drama === '妻子的三个闺蜜都离婚了')
  assert.deepEqual(line, { drama: '妻子的三个闺蜜都离婚了', work_id: 'hongguo:7710161887211883545', released: '1–5', owed: 5,
    latest_grant: { id: granted.granted.id, at: '2026-11-30T10:00:00+08:00', by: '主编1' } })
  assert.equal('in_force' in listed, false, 'no rows without a drama or detail')
  assert.match(listed.next, /list 带上 project/)
  assert.match(listed.sampled_at, /\+08:00$/)
})

test('list alone heads with production: dramas with a released episode unwritten, their backlog and the limit, which never refuses', async (t) => {
  const { rt, run, check, drama, stop } = await start({ mode: 'enforce' })
  t.after(stop)
  const script = '# 第1集\n\n1-1 夜 内 客厅\n\n人物：林夏\n\n林夏：（推门）我回来了，这一次不会再走。\n'
  const files = (folder, { raw = [], scripts = [], videos = [] }) => {
    for (const dir of ['原片', join('transcript', 'raw'), 'episodes']) mkdirSync(join(folder, dir), { recursive: true })
    for (const n of raw) writeFileSync(join(folder, 'transcript', 'raw', `${String(n).padStart(4, '0')}-v1.json`), '[{"text":"我回来了"}]')
    for (const n of scripts) writeFileSync(join(folder, 'episodes', `第${n}集.md`), script)
    for (const n of videos) writeFileSync(join(folder, '原片', `${String(n).padStart(4, '0')}.mp4`), 'video')
  }
  const folder = name => join(drama, '..', name)
  const otherWorkspace = join(rt.home, 'other-workspace')
  rt.state.bots.b.workDir = otherWorkspace
  // Released 1–3 with 3 unwritten: in production; its backlog is every raw result without a script, 3 and 4.
  files(drama, { raw: [1, 2, 3, 4], scripts: [1, 2] })
  await run({ action: 'grant', project: '.', episodes: '1-3' }, 'c')
  // Every released episode written: not in production, and its unreleased raw result is not summed.
  files(folder('写完了'), { raw: [1, 2, 3], scripts: [1, 2] })
  await run({ action: 'grant', project: folder('写完了'), episodes: '1-2' }, 'c')
  // All of a two-episode drama released, one script here and the other in a renamed copy with the same id elsewhere.
  files(folder('同剧-7000000000000000001'), { videos: [1, 2], scripts: [2] })
  files(join(otherWorkspace, '改名后的同剧-7000000000000000001'), { scripts: [1] })
  await run({ action: 'grant', project: folder('同剧-7000000000000000001'), episodes: 'all' }, 'c')
  // Released before anything was downloaded: in production.
  files(folder('刚放行'), {})
  await run({ action: 'grant', project: folder('刚放行'), episodes: 'all' }, 'c')
  // A folder that cannot be read any more: counted, and named.
  files(folder('读不到'), {})
  await run({ action: 'grant', project: folder('读不到'), episodes: '1-5' }, 'c')
  rmSync(folder('读不到'), { recursive: true, force: true })

  const listed = await run({ action: 'list' }, 'b')
  assert.deepEqual(listed.production, { count: 3, cap: 'none', backlog: 2, backlog_cap: 'none', at_cap: false,
    dramas: ['迷雾迷饺', '刚放行', '读不到'], unreadable: ['读不到'] })
  assert.equal('production' in await run({ action: 'list', project: '.' }, 'b'), false, 'only the list without a drama')
  assert.equal('production' in await run({ action: 'list', detail: true }, 'b'), false, 'only the list without detail')

  assert.equal((await run({ action: 'settings', production_cap: 3 }, 'c')).state, 'refused', 'only the person changes settings')
  assert.equal((await run({ action: 'settings', production_cap: 1001 }, 'a', TYPED)).state, 'refused')
  assert.equal((await run({ action: 'settings', production_cap: 3 }, 'a', TYPED)).production_cap, 3)
  const full = await run({ action: 'list' }, 'b')
  assert.deepEqual([full.production.cap, full.production.at_cap, full.production.note], [3, true, '到上限了（只提示，不拦）'])
  assert.equal((await check('b', [3])).go, true, 'the production limit refuses nothing')
  assert.equal((await run({ action: 'settings', production_cap: 0 }, 'a', TYPED)).production_cap, 'none')
  assert.equal((await run({ action: 'list' }, 'b')).production.at_cap, false)
})

test('a summary keeps to sixty dramas and detail comes in pages of twenty', async (t) => {
  const { run, drama, stop } = await start({ mode: 'warn' })
  t.after(stop)
  for (let index = 1; index <= 65; index += 1) {
    const folder = join(drama, '..', `剧${index}`)
    mkdirSync(join(folder, '原片'), { recursive: true })
    await run({ action: 'grant', project: folder, episodes: '1-3' }, 'c')
  }
  for (let index = 1; index <= 25; index += 1) await run({ action: 'grant', project: '.', episodes: String(index) }, 'c')
  const listed = await run({ action: 'list' }, 'b')
  assert.equal(listed.dramas.length, 60)
  assert.equal(listed.dramas_total, 66)
  assert.deepEqual(listed.dramas.slice(0, 3).map(row => row.drama), ['迷雾迷饺', '剧65', '剧64'])
  assert.equal(listed.dramas.some(row => row.drama === '剧1'), false)
  assert.ok(JSON.stringify(listed).length < 12_000, `summary is ${JSON.stringify(listed).length} characters`)
  const first = await run({ action: 'list', project: '.' }, 'b')
  assert.deepEqual([first.in_force.length, first.totals.in_force, first.next_page, first.page_size], [20, 25, 2, 20])
  const second = await run({ action: 'list', project: '.', page: 2 }, 'b')
  assert.deepEqual([second.in_force.length, second.next_page], [5, undefined])
  const all = await run({ action: 'list', detail: true }, 'b')
  assert.deepEqual([all.in_force.length, all.totals.in_force], [20, 65 * 1 + 25])
})

test('a grant that unrevoked grants already cover answers already and writes nothing, unless forced or partly new', async (t) => {
  const { run, records, stop } = await start({ mode: 'enforce' })
  t.after(stop)
  const first = await run({ action: 'grant', project: '.', episodes: '1-12' }, 'c')
  const again = await run({ action: 'grant', project: '.', episodes: '3-5,9' }, 'a', TYPED)
  assert.equal(again.state, 'already')
  assert.deepEqual(again.covered_by.map(row => row.id), [first.granted.id])
  assert.match(again.reason, /force: true/)
  assert.equal(records().length, 1)
  assert.equal((await run({ action: 'grant', project: '.', episodes: '10-13' }, 'c')).state, 'done')
  assert.equal((await run({ action: 'grant', project: '.', episodes: 'all' }, 'c')).state, 'done')
  assert.equal((await run({ action: 'grant', project: '.', episodes: '1-12', force: true }, 'c')).state, 'done')
  await run({ action: 'revoke', id: first.granted.id }, 'c')
  assert.equal((await run({ action: 'grant', project: '.', episodes: 'all' }, 'c')).state, 'already')
  const shelf = await run({ action: 'grant', scope: 'publish', work_id: '7653082592249400382' }, 'c')
  assert.equal(shelf.state, 'done')
  assert.equal((await run({ action: 'grant', scope: 'publish', work_id: 'hongguo:7653082592249400382' }, 'c')).state, 'already')
  assert.equal(records().filter(row => row.action === 'grant').length, 5)
})

test('detail includes the grant ids withdrawn on each page', async (t) => {
  const { run, stop } = await start({ mode: 'enforce' })
  t.after(stop)
  const grants = []
  for (let index = 1; index <= 21; index += 1) {
    const { granted } = await run({ action: 'grant', project: '.', episodes: String(index) }, 'c')
    grants.push(granted.id)
    await run({ action: 'revoke', id: granted.id }, 'c')
  }
  const first = await run({ action: 'list', project: '.' }, 'b')
  const last = await run({ action: 'list', project: '.', page: first.next_page }, 'b')
  assert.deepEqual(first.revoked_grants, grants.slice(0, 20))
  assert.deepEqual(last.revoked.map(row => row.revokes), grants.slice(20))
  assert.deepEqual(last.revoked_grants, grants.slice(20))
  assert.equal(last.next_page, undefined)
})

test('a still-waiting transcription grant does not cover a request that starts sooner', async (t) => {
  const { run, check, stop } = await start({ mode: 'enforce' })
  t.after(stop)
  const request = { action: 'grant', project: '.', episodes: '1-3' }
  const later = await run({ ...request, from: '2026-11-30T12:00+08:00' }, 'c')
  assert.equal(later.state, 'done')
  assert.equal((await run({ ...request, from: '2026-11-30T13:00+08:00' }, 'c')).state, 'already')
  assert.equal((await check('b', [2])).go, false)
  assert.equal((await run(request, 'c')).state, 'done')
  assert.equal((await check('b', [2])).go, true)
})

test('a still-waiting publish grant does not cover an earlier release', async (t) => {
  const { run, stop } = await start({ mode: 'enforce' })
  t.after(stop)
  const request = { action: 'grant', scope: 'publish', work_id: '7653082592249400382' }
  assert.equal((await run({ ...request, from: '2026-11-30T13:00+08:00' }, 'c')).state, 'done')
  const early = await run({ ...request, from: '2026-11-30T11:00+08:00' }, 'c')
  assert.equal(early.state, 'done')
  const duplicate = await run({ ...request, from: '2026-11-30T12:00+08:00' }, 'c')
  assert.equal(duplicate.state, 'already')
  assert.deepEqual(duplicate.covered_by.map(grant => grant.id), [early.granted.id])
})

test('a releaser holds the whole team: under enforce every Bot submission is refused, released or not, until it is open again', async (t) => {
  const { run, check, advance, stop } = await start({ mode: 'enforce' })
  t.after(stop)
  await run({ action: 'grant', project: '.', episodes: '1-12' }, 'c')
  assert.equal((await run({ action: 'gate', gate: 'hold' }, 'c')).state, 'refused', 'a hold needs its reason')
  assert.equal((await run({ action: 'gate', gate: 'hold', note: '积压 26' }, 'b')).state, 'refused', 'not on the release list')
  const held = await run({ action: 'gate', gate: 'hold', note: '积压 26，超过 20' }, 'c')
  assert.deepEqual([held.state, held.previous, held.gate.state, held.gate.by, held.gate.reason], ['done', 'open', 'hold', '主编1', '积压 26，超过 20'])
  assert.equal((await run({ action: 'gate', gate: 'hold', note: '再停' }, 'c')).state, 'already')
  advance(90 * 60_000)
  const refused = await check('b', [3])
  assert.equal(refused.go, false)
  assert.match(refused.reason, /全队停批中：主编1 于 .* 定的（积压 26，超过 20），已停 1 小时 30 分钟/)
  assert.equal((await check('b', [3], TYPED)).go, true, 'the person typing always goes ahead')
  const listed = await run({ action: 'list' }, 'b')
  assert.deepEqual([listed.gate.state, listed.gate.for], ['hold', '1 小时 30 分钟'])
  assert.equal((await run({ action: 'gate', gate: 'open' }, 'c')).gate.state, 'open')
  assert.equal((await check('b', [3])).go, true)
  const read = await run({ action: 'gate' }, 'b')
  assert.deepEqual(read.changes.map(change => change.state), ['open', 'hold'])
})

test('warned, a hold lets the submission go ahead and tells the Bot', async (t) => {
  const { run, check, stop } = await start({ mode: 'warn' })
  t.after(stop)
  await run({ action: 'grant', project: '.', episodes: '1-12' }, 'c')
  await run({ action: 'gate', gate: 'hold', note: '积压 26' }, 'c')
  const decision = await check('b', [2])
  assert.equal(decision.go, true)
  assert.match(decision.notice, /全队停批中.*现在是提醒档：这次照常提交了。/)
})

test('with a backlog limit, a submission that would leave a drama more raw results without a script than the limit is refused', async (t) => {
  const { run, check, drama, stop } = await start({ mode: 'enforce' })
  t.after(stop)
  const script = '# 第1集\n\n1-1 夜 内 客厅\n\n人物：林夏\n\n林夏：（推门）我回来了，这一次不会再走。\n'
  mkdirSync(join(drama, 'transcript', 'raw'), { recursive: true })
  mkdirSync(join(drama, 'episodes'), { recursive: true })
  for (const n of [1, 2, 3, 4, 5]) writeFileSync(join(drama, 'transcript', 'raw', `${String(n).padStart(4, '0')}-v1.json`), '[{"text":"我回来了"}]')
  for (const n of [1, 2]) writeFileSync(join(drama, 'episodes', `第${n}集.md`), script)
  await run({ action: 'grant', project: '.', episodes: '1-12' }, 'c')
  assert.equal((await run({ action: 'settings', backlog_cap: 4 }, 'c')).state, 'refused', 'only the person changes settings')
  const set = await run({ action: 'settings', backlog_cap: 4 }, 'a', TYPED)
  assert.equal(set.backlog_cap, 4)
  const refused = await check('b', [6, 7])
  assert.equal(refused.go, false)
  assert.match(refused.reason, /《迷雾迷饺》积压（有 raw、没正文，含在途转写）现在 3 集，这次提交后会到 5 集，超过每部剧 4 集的上限/)
  assert.equal((await check('b', [6])).go, true, 'up to the limit')
  assert.equal((await check('b', [3])).go, true, 'a raw result done again adds nothing')
  assert.equal((await run({ action: 'settings', backlog_cap: 0 }, 'a', TYPED)).backlog_cap, 'none')
  assert.equal((await check('b', [6, 7])).go, true)
})

test('two simultaneous starts cannot both take the last transcription backlog slot', async (t) => {
  const host = await start({ mode: 'enforce' })
  t.after(host.stop)
  await host.run({ action: 'grant', project: '.', episodes: '1-12' }, 'c')
  await host.run({ action: 'settings', backlog_cap: 1 }, 'a', TYPED)
  const answers = await Promise.all([1, 2].map(number => host.rt.transcribeRelease.checkTranscription({
    exec: host.exec('b'), project: host.drama, inputs: [join(host.drama, '原片', `第${number}集.mp4`)],
    pendingSources: async () => [],
  })))
  for (const answer of answers) answer.releaseReservation?.()
  assert.deepEqual(answers.map(answer => answer.go).sort(), [false, true])
})

test('overlapping starts reserve backlog slots until a pending receipt takes over', async (t) => {
  const host = await start({ mode: 'enforce' })
  const { run, drama, exec, restart, stop } = host
  t.after(stop)
  await run({ action: 'grant', project: '.', episodes: '1-12' }, 'c')
  await run({ action: 'settings', backlog_cap: 1 }, 'a', TYPED)
  const entered = Promise.withResolvers()
  const resume = Promise.withResolvers()
  let receipts = []
  const request = (number, pendingSources) => ({
    exec: exec('b'), project: drama, inputs: [join(drama, '原片', `第${number}集.mp4`)], pendingSources,
  })
  const startFirst = host.rt.transcribeRelease.checkTranscription(request(1, async () => {
    entered.resolve()
    await resume.promise
    return receipts
  }))
  let startSecond
  try {
    await entered.promise
    startSecond = host.rt.transcribeRelease.checkTranscription(request(2, async () => receipts))
  } finally {
    resume.resolve()
  }
  const first = await startFirst
  assert.equal(first.go, true)
  assert.equal(typeof first.releaseReservation, 'function')
  const second = await startSecond
  assert.equal(second.go, false)
  assert.match(second.reason, /现在 1 集，这次提交后会到 2 集/)
  receipts = request(1).inputs
  first.releaseReservation()
  const restarted = await restart()
  const restamped = await restarted.rt.transcribeRelease.checkTranscription(request(2, async () => receipts))
  assert.equal(restamped.go, false, 'the saved receipt fills the slot after Host restart')
  receipts = []
  const after = await restarted.rt.transcribeRelease.checkTranscription(request(2, async () => receipts))
  assert.equal(after.go, true)
  after.releaseReservation()
})

test('the backlog cap counts raw results above the largest local source episode', async (t) => {
  const { run, check, drama, stop } = await start({ mode: 'enforce' })
  t.after(stop)
  writeFileSync(join(drama, '原片', '0001.mp4'), 'local source')
  mkdirSync(join(drama, 'transcript', 'raw'), { recursive: true })
  writeFileSync(join(drama, 'transcript', 'raw', '0002-v1.json'), '[]')
  await run({ action: 'grant', project: '.', episodes: 'all' }, 'c')
  await run({ action: 'settings', backlog_cap: 1 }, 'a', TYPED)
  const decision = await check('b', [3])
  assert.equal(decision.go, false)
  assert.match(decision.reason, /现在 1 集，这次提交后会到 2 集/)
})

test('the backlog cap applies when the progress report omits long episode lists', async (t) => {
  const { run, check, drama, stop } = await start({ mode: 'enforce' })
  t.after(stop)
  writeFileSync(join(drama, '原片', '9999.mp4'), 'local source')
  mkdirSync(join(drama, 'transcript', 'raw'), { recursive: true })
  writeFileSync(join(drama, 'transcript', 'raw', '0001-v1.json'), '[]')
  const progress = await scanProgress(drama, { episodes: true, now: 0 })
  assert.match(progress.note, /逐集明细已省略/)
  await run({ action: 'grant', project: '.', episodes: 'all' }, 'c')
  await run({ action: 'settings', backlog_cap: 1 }, 'a', TYPED)
  const decision = await check('b', [2])
  assert.equal(decision.go, false)
  assert.match(decision.reason, /现在 1 集，这次提交后会到 2 集/)
})

test('copy backlog follows the drama id across workspaces and ignores a different id with the same title', async (t) => {
  const { rt, run, check, drama, stop } = await start({ mode: 'enforce' })
  t.after(stop)
  const project = join(drama, '..', '同名剧-7000000000000000001')
  const otherWorkspace = join(rt.home, 'other-workspace')
  const unrelated = join(otherWorkspace, '同名剧-7000000000000000002', 'transcript', 'raw')
  const copy = join(otherWorkspace, '改名后的同剧-7000000000000000001')
  rt.state.bots.b.workDir = otherWorkspace
  mkdirSync(join(project, '原片'), { recursive: true })
  mkdirSync(unrelated, { recursive: true })
  writeFileSync(join(unrelated, '0001-v1.json'), '[]')
  await run({ action: 'grant', project, episodes: 'all' }, 'c')
  await run({ action: 'settings', backlog_cap: 1 }, 'a', TYPED)
  assert.equal((await check('b', [2], undefined, project)).go, true)
  const raw = join(copy, 'transcript', 'raw')
  mkdirSync(raw, { recursive: true })
  writeFileSync(join(raw, '0001-v1.json'), '[]')
  const decision = await check('b', [2], undefined, project)
  assert.equal(decision.go, false)
  assert.match(decision.reason, /现在 1 集，这次提交后会到 2 集/)
  mkdirSync(join(project, 'episodes'), { recursive: true })
  writeFileSync(join(project, 'episodes', '第1集.md'), '# 第1集\n\n1-1 夜 内 客厅\n\n人物：林夏\n\n林夏：（推门）我回来了，这一次不会再走。\n')
  assert.equal((await check('b', [2], undefined, project)).go, true)
})

test('a project without an id counts its own files when its title matches two different ids', async (t) => {
  const { rt, run, check, drama, stop } = await start({ mode: 'enforce' })
  t.after(stop)
  const workspace = join(rt.home, 'other-workspace')
  rt.state.bots.b.workDir = workspace
  const ownRaw = join(drama, 'transcript', 'raw')
  const firstRaw = join(workspace, '迷雾迷饺-7000000000000000001', 'transcript', 'raw')
  for (const dir of [ownRaw, firstRaw]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(ownRaw, '0001-v1.json'), '[]')
  writeFileSync(join(firstRaw, '0002-v1.json'), '[]')
  await run({ action: 'grant', project: '.', episodes: 'all' }, 'c')
  await run({ action: 'settings', backlog_cap: 2 }, 'a', TYPED)
  assert.match((await check('b', [4])).reason, /现在 2 集，这次提交后会到 3 集/)

  const otherRaw = join(workspace, '迷雾迷饺-7000000000000000002', 'transcript', 'raw')
  mkdirSync(otherRaw, { recursive: true })
  writeFileSync(join(otherRaw, '0003-v1.json'), '[]')
  assert.equal((await check('b', [4])).go, true)

  writeFileSync(join(ownRaw, '0005-v1.json'), '[]')
  assert.match((await check('b', [4])).reason, /现在 2 集，这次提交后会到 3 集/)
})

test('after restarting, the team hold and its history cover another drama until the releaser reopens it', async (t) => {
  const { run, drama, restart, advance, stop } = await start({ mode: 'enforce' })
  t.after(stop)
  const another = join(drama, '..', '另一部剧')
  mkdirSync(join(another, '原片'), { recursive: true })
  await run({ action: 'grant', project: another, episodes: 'all' }, 'c')
  await run({ action: 'grant', project: drama, episodes: 'all' }, 'c')
  const held = await run({ action: 'gate', gate: 'hold', note: '写完积压场次' }, 'c')
  assert.equal(held.state, 'done')
  advance(60_000)
  const loaded = await restart()
  for (const project of [drama, another]) {
    const decision = await loaded.check('b', [1], undefined, project)
    assert.equal(decision.go, false)
    assert.match(decision.reason, /写完积压场次.*已停 1 分钟/)
  }
  assert.equal((await loaded.run({ action: 'gate', gate: 'open' }, 'c')).state, 'done')
  const reopened = await restart()
  const gate = await reopened.run({ action: 'gate' }, 'b')
  assert.deepEqual(gate.changes.map(change => change.state), ['open', 'hold'])
  for (const project of [drama, another]) {
    assert.equal((await reopened.check('b', [1], undefined, project)).go, true)
  }
})

test('a hold set while a start waits for the release store still refuses that start', async (t) => {
  const entered = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const rows = []
  let wait = false
  const service = {
    async list() {
      if (wait) {
        entered.resolve()
        await resume.promise
      }
      return rows
    },
    async append(row) { rows.push(row); return row },
  }
  const { run, check, stop } = await start({ mode: 'enforce', store: 'service', service })
  t.after(stop)
  await run({ action: 'grant', project: '.', episodes: 'all' }, 'c')
  wait = true
  const pending = check('b', [1])
  try {
    await entered.promise
    assert.equal((await run({ action: 'gate', gate: 'hold', note: '写完积压场次' }, 'c')).state, 'done')
  } finally {
    resume.resolve()
  }
  const decision = await pending
  assert.equal(decision.go, false)
  assert.match(decision.reason, /全队停批中.*写完积压场次/)
})

test('a read-only host refuses to reopen a stored hold or change its backlog cap', async (t) => {
  const gate = { state: 'hold', at: '2026-11-30T10:00:00+08:00', by: '主编1', reason: '写完积压场次' }
  const prefs = { transcribeRelease: { gate, gateLog: [gate], backlogCap: 3, releasers: ['c'] } }
  const { rt, run, stop } = await start({ mode: 'enforce', prefs, readOnly: true })
  t.after(stop)
  assert.match(rt.readOnly(), /open in another dsh/)
  assert.equal((await run({ action: 'gate', gate: 'open' }, 'c')).state, 'refused')
  assert.equal((await run({ action: 'settings', backlog_cap: 0 }, 'a', TYPED)).state, 'refused')
  const settings = await run({ action: 'settings' }, 'b')
  assert.equal(settings.gate.state, 'hold')
  assert.equal(settings.backlog_cap, 3)
  assert.deepEqual((await run({ action: 'gate' }, 'b')).changes, [gate])
})

test('a start waits for a reopening write and keeps the hold when saving fails', async (t) => {
  const { rt, run, check, stop } = await start({ mode: 'enforce' })
  t.after(stop)
  await run({ action: 'grant', project: '.', episodes: 'all' }, 'c')
  await run({ action: 'gate', gate: 'hold', note: '写完积压场次' }, 'c')
  const saving = Promise.withResolvers()
  const write = Promise.withResolvers()
  const save = rt.save
  rt.save = async options => {
    assert.deepEqual(options, { required: true })
    saving.resolve()
    await write.promise
  }
  const reopening = assert.rejects(run({ action: 'gate', gate: 'open' }, 'c'), { code: 'bot/release-settings-save-failed' })
  await saving.promise
  const selfOf = rt.selfOf
  let checkedCaller = false
  rt.selfOf = (...args) => { checkedCaller = true; return selfOf(...args) }
  const pending = check('b', [1])
  try {
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(checkedCaller, false)
  } finally {
    write.reject(new Error('fixture write failed'))
    rt.save = save
    rt.selfOf = selfOf
  }
  await reopening
  const decision = await pending
  assert.equal(decision.go, false)
  assert.match(decision.reason, /全队停批中.*写完积压场次/)
  assert.equal((await run({ action: 'gate' }, 'b')).gate.state, 'hold')
})

test('a failed hold write keeps the previous gate and its history', async (t) => {
  const { rt, run, stop } = await start({ mode: 'enforce', prefs: { transcribeRelease: { releasers: ['c'] } } })
  t.after(stop)
  const save = rt.save
  try {
    rt.save = async options => {
      assert.deepEqual(options, { required: true })
      throw new Error('fixture write failed')
    }
    await assert.rejects(run({ action: 'gate', gate: 'hold', note: '写完积压场次' }, 'c'), { code: 'bot/release-settings-save-failed' })
    const status = await run({ action: 'gate' }, 'b')
    assert.deepEqual([status.gate.state, status.changes], ['open', []])
  } finally {
    rt.save = save
  }
})
