/** A damaged ownership index is set aside and rebuilt from the original checkpoints instead of blocking every claim. */
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import * as files from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { SessionId } from '@deepseek-ai/dsh-session'
import { expect, it, onTestFinished, vi } from 'vitest'
import { GenerationWatchLockStuck, GenerationWatchOwnershipConflict, GenerationWatchStore, unsentSuccessorId,
  type GenerationWatchRepair, type GenerationWatchRun } from '../src/generation-watch-store.ts'

vi.mock('node:fs/promises', async original => ({ ...await original<typeof import('node:fs/promises')>() }))

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'generation-index-repair-'))
  onTestFinished(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }) })
  const run = (id: string, session: string, keys: string[], createdAt: number): GenerationWatchRun => ({
    id: id.length === 64 ? id : id.repeat(64), sessionId: SessionId(session), createdAt, deadlineAt: createdAt + 10,
    packs: keys.map(key => ({ key: key.repeat(64), previewPath: join(root, `${key}.json`) })) })
  return { root, run, store: new GenerationWatchStore(root) }
}

const names = async (root: string) => (await readdir(root)).sort()
const reportOf = async (root: string): Promise<GenerationWatchRepair> => {
  const file = (await names(root)).find(name => name.startsWith('repair-'))
  if (file === undefined) throw new Error('Missing repair report')
  return JSON.parse(await readFile(join(root, file), 'utf8')) as GenerationWatchRepair
}

it.each([
  ['an empty', '', '是 0 字节的空文件'],
  ['a zero-filled', '\0'.repeat(48), '内容全是零字节'],
  ['a truncated', '{"version":2,"keys":{', '不是完整的 JSON'],
  ['a foreign', '{"version":3}', '内容不是这类记录的格式'],
])('sets %s ownership index aside unchanged, rebuilds it and keeps every original key owned', async (_label, bytes, reason) => {
  const f = await fixture()
  const original = f.run('a', 'producer', ['b'], 1)
  await f.store.create(original)
  await writeFile(join(f.root, 'ownership.v2.json'), bytes)
  // A new key proceeds; the original key still belongs to its original Session.
  await f.store.claimAndCreate(f.run('c', 'producer', ['d'], 2))
  await expect(f.store.claimAndCreate(f.run('e', 'intruder', ['b'], 3))).rejects.toBeInstanceOf(GenerationWatchOwnershipConflict)
  const aside = (await names(f.root)).filter(name => name.startsWith('ownership.v2.json.damaged-'))
  expect(aside).toHaveLength(1)
  expect(await readFile(join(f.root, aside[0]!), 'utf8')).toBe(bytes)
  expect(await f.store.mayObserve(original.id)).toBe(true)
  const [notice, ...rest] = f.store.takeRepairNotices()
  expect(rest).toEqual([])
  expect(notice).toContain(`ownership.v2.json${reason}`)
  expect(notice).toContain('按 1 份提交记录重建了索引，新的生成照常提交。')
  expect(notice).not.toContain('重复扣费')
  expect(notice).toContain(join(f.root, 'repair-'))
  expect(await reportOf(f.root)).toMatchObject({ rebuiltRuns: 1, unplacedKeys: [],
    setAside: [{ from: 'ownership.v2.json', file: aside[0], reason }] })
  // The rebuilt index was saved: later reads neither repair again nor report again.
  await f.store.claimOwnership(original)
  expect(f.store.takeRepairNotices()).toEqual([])
  expect((await names(f.root)).filter(name => name.startsWith('repair-'))).toHaveLength(1)
})

it('restores an explicit unsent retry and an adoption as the no-send hand-overs they were', async () => {
  const f = await fixture()
  const unsent = f.run('a', 'producer', ['b', 'c'], 1)
  await f.store.create(unsent)
  await f.store.recordNoSend(unsent.id)
  const retry = { ...unsent, id: unsentSuccessorId(unsent.id), createdAt: 2 }
  await f.store.retryUnsent(unsent.id, retry)
  const sole = f.run('d', 'producer', ['e', 'f'], 3)
  await f.store.create(sole)
  await f.store.recordNoSend(sole.id)
  const adopter = f.run('7', 'producer', ['e'], 4)
  await f.store.adoptUnsent(adopter)
  const before = await readFile(join(f.root, 'ownership.v2.json'), 'utf8')
  await writeFile(join(f.root, 'ownership.v2.json'), '')
  await writeFile(join(f.root, 'ownership.v1.json'), '\0\0\0')
  expect(await f.store.isRetired(unsent.id)).toBe(true)
  expect(await f.store.hasNoSend(sole.id)).toBe(true)
  const rebuilt = JSON.parse(await readFile(join(f.root, 'ownership.v2.json'), 'utf8')) as { keys: Record<string, { runId: string }> }
  const original = JSON.parse(before) as typeof rebuilt
  expect(Object.fromEntries(Object.entries(rebuilt.keys).map(([key, owner]) => [key, owner.runId])))
    .toEqual(Object.fromEntries(Object.entries(original.keys).map(([key, owner]) => [key, owner.runId])))
  expect((await reportOf(f.root)).setAside.map(item => item.from).sort()).toEqual(['ownership.v1.json', 'ownership.v2.json'])
})

it('sets aside a damaged checkpoint and a run it cannot place, and asks for a provider check before resubmitting', async () => {
  const f = await fixture()
  const placed = f.run('a', 'producer', ['b'], 1)
  await f.store.create(placed)
  const lost = f.run('c', 'producer', ['d'], 2)
  await f.store.create(lost)
  await writeFile(join(f.root, 'ownership.v2.json'), '')
  await writeFile(join(f.root, `${lost.id}.json`), '')
  // The same key under another Session can never be a hand-over; the later record is not chosen.
  const clash = f.run('e', 'intruder', ['b'], 3)
  await writeFile(join(f.root, `${clash.id}.json`), JSON.stringify({ ...clash,
    packs: clash.packs.map(pack => ({ ...pack, previewPath: placed.packs[0]!.previewPath, taskId: 5501 })) }))
  await f.store.claimOwnership(placed)
  const report = await reportOf(f.root)
  expect(report.rebuiltRuns).toBe(1)
  expect(report.unplacedKeys).toEqual(['d'.repeat(64)])
  expect(report.keptLegacy).toMatch(/^ownership\.v1\.json\.before-repair-/u)
  expect(Object.keys((JSON.parse(await readFile(join(f.root, report.keptLegacy!), 'utf8')) as { keys: object }).keys))
    .toContain('d'.repeat(64))
  expect(report.setAside).toEqual(expect.arrayContaining([
    expect.objectContaining({ from: `${lost.id}.json`, reason: '是 0 字节的空文件' }),
    expect.objectContaining({ from: `${clash.id}.json`, keys: ['b'.repeat(64)], taskIds: [5501] }),
  ]))
  expect(await f.store.listAll()).toEqual([placed])
  const [notice] = f.store.takeRepairNotices()
  expect(notice).toContain('有 2 份提交记录无法核对，已改名留存')
  expect(notice).toContain('剧变任务 5501')
  expect(notice).toContain(`旧索引记着、但找不到原提交记录的 key：${'d'.repeat(12)}`)
  expect(notice).toContain('jubian_storyboard reconcile_video')
  expect(notice).toContain('免得重复扣费')
})

it('keeps the writer lock while retrying a Windows checkpoint rename and admits one dispatch owner', async () => {
  const f = await fixture()
  const second = new GenerationWatchStore(f.root)
  const run = f.run('a', 'producer', ['b'], 1)
  const damaged = `${'c'.repeat(64)}.json`, checkpoint = join(f.root, damaged)
  const bytes = Buffer.from([0xff, 0, 0x80])
  await writeFile(checkpoint, bytes)
  await writeFile(join(f.root, 'ownership.v2.json'), '{')
  const rename = files.rename, attempts: string[] = []
  const failures = ['EACCES', 'EBUSY', 'EPERM']
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  vi.spyOn(files, 'rename').mockImplementation(async (from, to) => {
    if (from === checkpoint) {
      attempts.push(String(to))
      await expect(withFileLock(join(f.root, 'ownership.v1.json'), async () => {}, { waitMs: 0 }))
        .rejects.toThrow('timed out waiting for the writer lock')
      expect(await readFile(checkpoint)).toEqual(bytes)
      const code = failures.shift()
      if (code !== undefined) throw Object.assign(new Error('checkpoint busy'), { code })
    }
    await rename(from, to)
  })
  const claims = await Promise.allSettled([f.store.claimAndCreate(run), second.claimAndCreate(run)])
  expect(claims).toEqual(expect.arrayContaining([
    { status: 'fulfilled', value: true }, { status: 'fulfilled', value: false },
  ]))
  const report = await reportOf(f.root), saved = report.setAside.find(item => item.from === damaged)!
  expect(attempts).toEqual(Array.from({ length: 4 }, () => join(f.root, saved.file)))
  expect(await readFile(join(f.root, saved.file))).toEqual(bytes)
  await expect(stat(checkpoint)).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await names(f.root)).filter(name => name.startsWith('repair-'))).toEqual([report.report])
  expect([...f.store.takeRepairNotices(), ...second.takeRepairNotices()]).toHaveLength(1)
  expect(await second.load(run.id)).toEqual(run)
})

it('leaves a non-file checkpoint and the damaged index in place after a failed rename, then moves the entry intact', async () => {
  const f = await fixture()
  const run = f.run('a', 'producer', ['b'], 1)
  const damaged = `${'c'.repeat(64)}.json`, checkpoint = join(f.root, damaged)
  const index = join(f.root, 'ownership.v2.json')
  await mkdir(checkpoint)
  await writeFile(join(checkpoint, 'evidence'), 'retained')
  await writeFile(index, '{')
  const rename = files.rename, failure = Object.assign(new Error('rename failed'), { code: 'EIO' })
  const fault = vi.spyOn(files, 'rename').mockImplementation(async (from, to) => {
    if (from === checkpoint) throw failure
    await rename(from, to)
  })
  await expect(f.store.claimAndCreate(run)).rejects.toBe(failure)
  expect(await readFile(index, 'utf8')).toBe('{')
  expect(await readFile(join(checkpoint, 'evidence'), 'utf8')).toBe('retained')
  expect((await names(f.root)).filter(name => name.startsWith('repair-') || name.endsWith('.lock'))).toEqual([])
  expect(f.store.takeRepairNotices()).toEqual([])
  expect(await f.store.load(run.id)).toBeUndefined()
  fault.mockRestore()
  const restarted = new GenerationWatchStore(f.root)
  expect(await restarted.claimAndCreate(run)).toBe(true)
  const saved = (await reportOf(f.root)).setAside.find(item => item.from === damaged)!
  expect(saved.reason).toBe('不是普通文件')
  expect(await readFile(join(f.root, saved.file, 'evidence'), 'utf8')).toBe('retained')
  await expect(stat(checkpoint)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('leaves the damaged index in place when the repair stops before saving, and repairs it on the next claim', async () => {
  const f = await fixture()
  const original = f.run('a', 'producer', ['b'], 1)
  await f.store.create(original)
  await writeFile(join(f.root, 'ownership.v2.json'), '')
  // saveIndex is private: bracket access reaches it without an assertion, and an own property shadows it until deleted.
  const realSave = f.store['saveIndex'].bind(f.store)
  let failNext = true
  Object.defineProperty(f.store, 'saveIndex', { configurable: true, value: async (...args: Parameters<typeof realSave>) => {
    if (failNext) { failNext = false; throw new Error('power lost') }
    await realSave(...args)
  } })
  await expect(f.store.claimOwnership(original)).rejects.toThrow('power lost')
  expect(await readFile(join(f.root, 'ownership.v2.json'), 'utf8')).toBe('')
  expect(await readFile(join(f.root, `${original.id}.json`), 'utf8')).toContain(original.id)
  expect(f.store.takeRepairNotices()).toEqual([])
  Reflect.deleteProperty(f.store, 'saveIndex')
  await f.store.claimOwnership(original)
  expect(f.store.takeRepairNotices()).toHaveLength(1)
  expect(await f.store.mayObserve(original.id)).toBe(true)
})

it('still propagates a failed read that is not damage', async () => {
  const f = await fixture()
  await f.store.create(f.run('a', 'producer', ['b'], 1))
  await rm(join(f.root, 'ownership.v2.json'))
  await mkdir(join(f.root, 'ownership.v2.json'))
  await expect(f.store.claimOwnership(f.run('a', 'producer', ['b'], 1))).rejects.toMatchObject({ code: 'EISDIR' })
  expect(f.store.takeRepairNotices()).toEqual([])
})

it.each([
  ['an empty record', '', '锁文件是空的或没写完'],
  ['a live holder', `${String(process.pid)}\n`, `锁里记的进程号 ${String(process.pid)} 还在运行`],
])('explains an ownership lock with %s instead of timing out silently, and leaves it in place', async (_label, record, why) => {
  const f = await fixture()
  await f.store.create(f.run('a', 'producer', ['b'], 1))
  const lock = join(f.root, 'ownership.v1.json.lock')
  await writeFile(lock, record)
  const refusal = f.store.claimOwnership(f.run('a', 'producer', ['b'], 1))
  await expect(refusal).rejects.toBeInstanceOf(GenerationWatchLockStuck)
  await expect(refusal).rejects.toThrow(`生成任务记录的写锁一直没有释放：${lock}。${why}`)
  await expect(refusal).rejects.toThrow('把这个 .lock 文件改名保留（不要删除）')
  expect(await readFile(lock, 'utf8')).toBe(record)
}, 10_000)

it('explains a recovery lock left by a crash', async () => {
  const f = await fixture()
  const id = 'a'.repeat(64), lock = join(f.root, `${id}.recovery.lock`)
  await writeFile(lock, '')
  await expect(f.store.withRecoveryLease(id, new AbortController().signal, 50, async () => 'ran'))
    .rejects.toThrow(`生成任务记录的写锁一直没有释放：${lock}。锁文件是空的或没写完`)
  expect((await stat(lock)).size).toBe(0)
})
