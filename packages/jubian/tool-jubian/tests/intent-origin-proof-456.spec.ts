import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import { expect, it, onTestFinished } from 'vitest'
import { collectionMembership } from '../src/board-intent.ts'
import { actionState, captureEpisodeContext, contextPath, paidVideoIntent, recordActionTurn,
  taskCollectionMatch } from '../src/video-intent.ts'

const operator = SessionId('origin-proof-456')
const script = 4921
type State = ReturnType<typeof paidVideoIntent.stateSchema.parse>

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'video-origin-456-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const cwd = join(root, 'project')
  await mkdir(cwd)
  await writeFile(join(cwd, 'project_config.json'), JSON.stringify({ jubian_script_id: script }))
  const initial = paidVideoIntent.init({ ...Session.create(operator).header, cwd }, SessionLogOffset(0))
  const ledger = new JubianLedger({ root })
  let sequence = 0
  const say = (text: string, previous: State = initial) => paidVideoIntent.apply(previous, {
    seq: SessionSeq(++sequence), time: sequence, type: 'user/message', surfaceOp: 'append',
    data: createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }),
  })
  const bind = (state: State) => {
    captureEpisodeContext(root, operator, state)
    recordActionTurn(root, operator, state)
    if (!state.grantId) throw new Error('Expected a genuine operator source')
    const path = contextPath(root, operator, state.grantId) + '.collection'
    const signal = new AbortController().signal
    const check = (episode: number, storyboardId: number, rows?: readonly Record<string, unknown>[], allowCreate = true) =>
      taskCollectionMatch(root, operator, state, { projectDir: cwd, scriptId: script, episode, providerEpisodeId: 210 + episode,
        storyboardId, key: `observed-preview-${storyboardId}` }, signal, rows, allowCreate, ledger)
    return { path, check }
  }
  return { say, bind, ledger }
}

function card(id: number, episode: number, pack: number, sortOrder = 0) {
  return { id, scriptId: script, episodeId: 210 + episode, episodeCount: episode, sortOrder,
    storyboardName: `EP${String(episode).padStart(2, '0')}-P${pack}`, isGenerate: 0,
    modelConfig: JSON.stringify({ modelId: 'happywan', prompt: `authored-card-${id}` }), storyboardMaterialList: [] }
}

it('keeps a historical group with no per-card versions out of a counted current collection', async () => {
  const task = await workspace()
  const state = task.say('第8集只生成现有的2张分镜视频。')
  expect(state.board).toMatchObject({ mode: 'execute', nonpositionalCollection: true })
  const { check, path } = task.bind(state)
  const rows = [card(81, 8, 3, 3), card(82, 8, 4, 4)]
  await expect(check(8, 81, rows, false)).resolves.toBeUndefined()
  await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  const match = await check(8, 81, rows)
  expect(match).toMatchObject({ owner: operator, inventory: [[81, 82]], boundary: { project: script } })
  const captured = await readFile(path, 'utf8')
  const [group] = collectionMembership.parse(JSON.parse(captured))
  if (!group?.versions) throw new Error('Expected the observed versions to be persisted')
  expect(Object.keys(group.versions)).toEqual(['81', '82'])
  expect(Object.values(group.versions).every(version => /^[0-9a-f]{64}$/u.test(version))).toBe(true)
  await expect(check(8, 82, rows, false)).resolves.toEqual(match)
  const replaced = [card(81, 8, 3, 3), card(83, 8, 4, 4)]
  await expect(check(8, 83, replaced)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(await readFile(path, 'utf8')).toBe(captured)
  const old = JSON.stringify(collectionMembership.parse(JSON.parse(captured)).map(({ versions: _versions, ...group }) => group))
  await writeFile(path, old)
  await expect(check(8, 82, rows)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(await readFile(path, 'utf8')).toBe(old)
  expect(await task.ledger.records()).toEqual([])
})

it('checks group membership again when reading a schema-valid but duplicate historical card', async () => {
  const task = await workspace()
  const state = task.say('第一集留着别动，后面从第二集一直到第三集都按原卡重做视频。')
  expect(state.board).toMatchObject({ source: state.messageId, mode: 'execute', nonpositionalCollection: true })
  const { check, path } = task.bind(state)
  const rows = [card(11, 1, 1), card(12, 1, 2), card(21, 2, 1), card(22, 2, 2), card(31, 3, 1), card(32, 3, 2)]
  await expect(check(1, 11, rows)).resolves.toBeUndefined()
  await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  const match = await check(2, 21, rows)
  expect(match).toMatchObject({ owner: operator, inventory: [[21, 22], [31, 32]], boundary: { project: script,
    slices: [{ episode: 2 }, { episode: 3 }] } })
  await expect(check(3, 32, undefined, false)).resolves.toEqual(match)
  const captured = collectionMembership.parse(JSON.parse(await readFile(path, 'utf8')))
  const duplicate = JSON.stringify(captured.map(group => group.episode === 3 ? { ...group, labels: { 21: 'EP03-P1', 32: 'EP03-P2' } } : group))
  expect(collectionMembership.parse(JSON.parse(duplicate))).toHaveLength(2)
  await writeFile(path, duplicate)
  await expect(check(3, 32, rows)).resolves.toBeUndefined()
  expect(await readFile(path, 'utf8')).toBe(duplicate)
  expect(await task.ledger.records()).toEqual([])
})

it('does not turn a literal command after empty lines into a live assignment', async () => {
  const task = await workspace()
  const prior = task.say('生成第8至9集视频。')
  expect(prior.grant).toMatchObject({ kind: 'episodes', first: 8, last: 9 })
  const reported = task.say('\n请摘录下面这条指令\n\n生成第8集视频。', prior)
  expect(reported.grant).toBeNull()
  expect(reported.interrupted).toBe(true)
  expect(reported.evidence).toMatchObject({ clauses: [{ index: 1, roles: ['read_or_quote'] }], missing: ['unsafe_context'] })
  const decision = task.say('请直接生成第10集视频。', reported)
  expect(actionState(decision).grant).toMatchObject({ kind: 'episodes', first: 10, last: 10 })
})
