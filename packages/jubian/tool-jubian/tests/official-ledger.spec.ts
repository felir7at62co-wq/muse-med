/** Exercise irreversible dispatch claims on a real private filesystem with simulated provider replies. */
import { createHash } from 'node:crypto'
import { chmod, copyFile, link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { dispatchOfficialOnce, dispatchOfficialVideoBatchOnce, lookupOfficialReceipt, lookupOfficialVideoBatchReceipt } from '../src/official-ledger.ts'

const owner = 'a'.repeat(64)
const request = 'c'.repeat(64)
const operation = 'generate_video'
const receipt = { taskId: '63635', scriptId: '456', storyboardIds: ['789'] }
const rejected = { name: 'OfficialProductionError', code: 'JUBIAN_MCP_LEDGER' }
const cancelled = { name: 'AbortError', code: 'ABORTED' }
const replay = { state: 'acknowledged', receipt, reused: true }
let base: string, home: string, root: string
let stop: AbortController

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'jubian-receipts-')))
  home = join(base, 'home')
  root = join(home, 'jubian-official-receipts')
  await mkdir(home, { mode: 0o700 })
  stop = new AbortController()
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

function send(dispatch: () => Promise<object>, identity = request) {
  return dispatchOfficialOnce(home, owner, operation, identity, stop.signal, dispatch)
}

function read() {
  return lookupOfficialReceipt(home, owner, operation, request)
}

async function claim(): Promise<string> {
  const keys = await readdir(root)
  expect(keys).toHaveLength(1)
  return join(root, keys[0]!)
}

async function blocked(): Promise<void> {
  const dispatch = vi.fn(async () => receipt)
  await expect(read()).rejects.toMatchObject(rejected)
  await expect(send(dispatch)).rejects.toMatchObject(rejected)
  expect(dispatch).not.toHaveBeenCalled()
}

it('reserves before I/O, allows no concurrent second send and returns the original IDs after a module reload', async () => {
  expect(await read()).toBeUndefined()
  expect(await readdir(home)).toEqual([])
  const dispatch = vi.fn(async () => {
    expect(await read()).toEqual({ state: 'unknown' })
    const duplicates = await Promise.all(Array.from({ length: 12 }, () => send(async () => ({ taskId: 8 }))))
    expect(duplicates).toEqual(Array(12).fill({ state: 'unknown', reused: true }))
    return receipt
  })
  const attempts = await Promise.all(Array.from({ length: 12 }, () => send(dispatch)))
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(attempts.filter(result => !result.reused)).toEqual([{ ...replay, reused: false }])
  expect(attempts.filter(result => result.reused)).toHaveLength(11)
  vi.resetModules()
  const fresh = await import('../src/official-ledger.ts')
  const result = await fresh.dispatchOfficialOnce(home, owner.toUpperCase(), operation, request.toUpperCase(), stop.signal, dispatch)
  expect(result).toEqual(replay)
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(await read()).toEqual({ state: 'acknowledged', receipt })
})

it('separates account, operation and business request even when sessions share the same Host', async () => {
  const dispatch = vi.fn(async () => ({ taskId: 31 }))
  await send(dispatch)
  expect(await lookupOfficialReceipt(home, 'b'.repeat(64), operation, request)).toBeUndefined()
  await dispatchOfficialOnce(home, 'b'.repeat(64), operation, request, stop.signal, dispatch)
  await dispatchOfficialOnce(home, owner, 'generate_image', request, stop.signal, dispatch)
  await send(dispatch, 'd'.repeat(64))
  expect(dispatch).toHaveBeenCalledTimes(4)
  expect(await readdir(root)).toHaveLength(4)
})

it.each([
  ['create_workflow_project', { projectId: '912' }],
  ['create_storyboards', { storyboardIds: ['23', '42'] }],
  ['update_storyboard', { scriptId: '53', storyboardId: '65' }],
  ['batch_update_storyboard_model', { scriptId: '71', storyboardIds: ['93'], standardId: '102' }],
  ['add_storyboard_materials', { storyboardId: '120', addedCount: 50 }],
  ['generate_video', { taskId: '9'.repeat(40), storyboardIds: ['111'] }],
  ['generate_image', { taskId: '74', assetId: 20, scriptId: '61' }],
  ['generate_image', { taskId: '75', scriptId: '61', storyboardId: '12' }],
] as const)('round-trips only the allowed evidence of %s', async (name, value) => {
  const saved = await dispatchOfficialOnce(home, owner, name, request, stop.signal, async () => value)
  expect(saved).toEqual({ state: 'acknowledged', receipt: value, reused: false })
  expect(await lookupOfficialReceipt(home, owner, name, request)).toEqual({ state: 'acknowledged', receipt: value })
})

it.each([
  ['generate_video', {}],
  ['generate_video', { storyboardIds: ['35'], scriptId: '99' }],
  ['generate_image', { taskId: 0 }],
  ['generate_image', { taskId: '74', assetId: 20, scriptId: '61', storyboardId: '12' }],
  ['generate_video', { taskId: Number.MAX_SAFE_INTEGER + 1 }],
  ['generate_image', { taskId: '9'.repeat(41) }],
  ['generate_video', { taskId: '123', authorization: 'private-value' }],
  ['generate_video', { taskId: '123', prompt: 'private-value' }],
  ['generate_image', { taskId: 'https://example.invalid/private-value' }],
  ['create_workflow_project', { scriptId: '123' }],
  ['create_storyboards', { storyboardIds: [1, '1'] }],
  ['create_storyboards', { storyboardIds: Array.from({ length: 51 }, (_, i) => i + 1) }],
  ['add_storyboard_materials', { storyboardId: '120', addedCount: 0 }],
  ['update_storyboard', { storyboardId: '15' }],
  ['batch_update_storyboard_model', { scriptId: '567', storyboardIds: [] }],
] as const)('keeps incomplete or unsafe %s receipts unresolved and never writes their contents', async (name, value) => {
  const dispatch = vi.fn(async () => value)
  expect(await dispatchOfficialOnce(home, owner, name, request, stop.signal, dispatch)).toEqual({ state: 'unknown', reused: false })
  expect(await dispatchOfficialOnce(home, owner, name, request, stop.signal, dispatch)).toEqual({ state: 'unknown', reused: true })
  expect(await readdir(await claim())).toEqual([])
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it.each(['timeout', 'disconnected', 'rate limit', 'denied'])('keeps the failed simulated dispatch reserved on restart (%#)', async (message) => {
  const dispatch = vi.fn(async () => { throw new Error(message + ': private-value') })
  expect(await send(dispatch)).toEqual({ state: 'unknown', reused: false })
  expect(await read()).toEqual({ state: 'unknown' })
  expect(await readdir(await claim())).toEqual([])
  vi.resetModules()
  const fresh = await import('../src/official-ledger.ts')
  expect(await fresh.dispatchOfficialOnce(home, owner, operation, request, stop.signal, dispatch)).toEqual({ state: 'unknown', reused: true })
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it('distinguishes cancellation before a claim from a cancellation during dispatch', async () => {
  const dispatch = vi.fn(async () => receipt)
  stop.abort('private-value')
  await expect(send(dispatch)).rejects.toMatchObject(cancelled)
  expect(await read()).toBeUndefined()
  stop = new AbortController()
  await expect(send(async () => { stop.abort('private-value'); return receipt })).rejects.toMatchObject(cancelled)
  stop = new AbortController()
  expect(await send(dispatch)).toEqual({ state: 'unknown', reused: true })
  expect(dispatch).not.toHaveBeenCalled()
})

it('propagates a callback abort without persisting its reason', async () => {
  await expect(send(async () => { throw new DOMException('private-value', 'AbortError') })).rejects.toMatchObject(cancelled)
  expect(await read()).toEqual({ state: 'unknown' })
  expect(await readdir(await claim())).toEqual([])
})

it('refuses incomplete Host scope, unsupported operations and path fragments without creating any claim', async () => {
  const dispatch = vi.fn(async () => receipt)
  for (const [location, account, name, key] of [
    ['relative', owner, operation, request],
    [join(home, 'missing'), owner, operation, request],
    [home, '', operation, request],
    [home, owner, operation, 'x'.repeat(64)],
    [home, owner, operation, '../escape'],
    [home, owner, 'retry_task', request],
    [home, owner, 'constructor', request],
  ] as const) {
    await expect(dispatchOfficialOnce(location, account, name, key, stop.signal, dispatch)).rejects.toMatchObject(rejected)
    await expect(lookupOfficialReceipt(location, account, name, key)).rejects.toMatchObject(rejected)
  }
  expect(dispatch).not.toHaveBeenCalled()
  expect(await readdir(home)).toEqual([])
})

it('rejects cross-account replacement, edited IDs and invalid or oversized records', async () => {
  await send(async () => receipt)
  const original = await claim()
  const file = join(original, 'receipt.json')
  const saved = await readFile(file, 'utf8')
  expect(saved).not.toContain(owner)
  expect(saved).not.toContain(request)
  await dispatchOfficialOnce(home, 'b'.repeat(64), operation, request, stop.signal, async () => ({ taskId: 9 }))
  const other = (await readdir(root)).find(key => join(root, key) !== original)!
  await copyFile(join(root, other, 'receipt.json'), file)
  await blocked()
  for (const changed of [saved.replace('63635', '63636'), '{', 'null', '{}', ' '.repeat(4097)]) {
    await writeFile(file, changed)
    await blocked()
    expect(await readFile(file, 'utf8')).toBe(changed)
  }
  await unlink(file)
  const dispatch = vi.fn(async () => receipt)
  expect(await send(dispatch)).toEqual({ state: 'unknown', reused: true })
  expect(dispatch).not.toHaveBeenCalled()
})

it('rejects a linked home, ledger, claim or acknowledgment and a hard-linked receipt', async () => {
  const outside = join(base, 'outside')
  await mkdir(outside, { mode: 0o700 })
  const alias = join(base, 'alias')
  await symlink(home, alias, 'junction')
  const dispatch = vi.fn(async () => receipt)
  await expect(dispatchOfficialOnce(alias, owner, operation, request, stop.signal, dispatch)).rejects.toMatchObject(rejected)
  await symlink(outside, root, 'junction')
  await blocked()
  await unlink(root)
  await send(dispatch)
  const original = await claim()
  const moved = join(base, 'moved')
  await rename(original, moved)
  await symlink(moved, original, 'junction')
  await blocked()
  await unlink(original)
  await rename(moved, original)
  const file = join(original, 'receipt.json')
  const target = join(outside, 'target')
  await link(file, target)
  await blocked()
  await unlink(file)
  await symlink(target, file)
  await blocked()
  expect(await lstat(file)).toMatchObject({ nlink: 1 })
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it('refuses to overwrite evidence planted or replaced during the external attempt', async () => {
  const dispatch = vi.fn(async () => {
    await writeFile(join(await claim(), 'receipt.json'), '{}', { mode: 0o600 })
    return receipt
  })
  await expect(send(dispatch)).rejects.toMatchObject(rejected)
  await blocked()
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it('stops if the reserved directory is exchanged while awaiting the external response', async () => {
  await expect(send(async () => {
    const path = await claim()
    await rename(path, join(base, 'original'))
    await mkdir(path, { mode: 0o700 })
    return receipt
  })).rejects.toMatchObject(rejected)
  expect(await read()).toEqual({ state: 'unknown' })
})

it.skipIf(process.platform === 'win32')('uses private modes and refuses writable homes and exposed entries', async () => {
  await send(async () => receipt)
  const original = await claim()
  for (const [path, mode] of [[root, 0o700], [original, 0o700], [join(original, 'receipt.json'), 0o600]] as const) {
    expect((await lstat(path)).mode & 0o777).toBe(mode)
    await chmod(path, mode | 0o040)
    await blocked()
    await chmod(path, mode)
  }
  await chmod(home, 0o770)
  await blocked()
})

const second = 'd'.repeat(64), third = 'e'.repeat(64)
const batch = [request, second]
const unresolved = { state: 'unknown', reused: true }

function video(identities: string[], dispatch: () => Promise<object>) {
  return dispatchOfficialVideoBatchOnce(home, owner, identities, stop.signal, dispatch)
}

it('replays only the exact video set across restarts, including reversed order', async () => {
  const dispatch = vi.fn(async () => ({ taskId: '987', storyboardIds: ['100', '101'] }))
  expect(await lookupOfficialVideoBatchReceipt(home, owner, batch)).toBeUndefined()
  const first = await video(batch, dispatch)
  expect(first).toEqual({ state: 'acknowledged', receipt: { taskId: '987', storyboardIds: ['100', '101'] }, reused: false })
  vi.resetModules()
  const fresh = await import('../src/official-ledger.ts')
  const reversed = [second, request]
  expect(await fresh.lookupOfficialVideoBatchReceipt(home, owner, reversed)).toEqual({ state: 'acknowledged', receipt: first.receipt })
  expect(await fresh.dispatchOfficialVideoBatchOnce(home, owner, reversed, stop.signal, dispatch)).toEqual({ ...first, reused: true })
  expect(await fresh.dispatchOfficialVideoBatchOnce(home, owner, [request], stop.signal, dispatch)).toEqual(unresolved)
  expect(await fresh.lookupOfficialReceipt(home, owner, operation, second)).toEqual({ state: 'unknown' })
  expect(await send(dispatch, second)).toEqual(unresolved)
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it('refuses an overlapping batch without consuming the unaffected card or leaking another order', async () => {
  const dispatch = vi.fn(async () => ({ taskId: '1001' }))
  await video(batch, dispatch)
  const mixed = [third, request]
  expect(await video(mixed, dispatch)).toEqual(unresolved)
  expect(await lookupOfficialVideoBatchReceipt(home, owner, mixed)).toEqual({ state: 'unknown' })
  expect(await lookupOfficialVideoBatchReceipt(home, owner, [third])).toBeUndefined()
  expect(await video([third], dispatch)).toEqual({ state: 'acknowledged', receipt: { taskId: '1001' }, reused: false })
  expect(await video([third, second], dispatch)).toEqual(unresolved)
  expect(dispatch).toHaveBeenCalledTimes(2)
})

it('does not combine separately acknowledged single-card submissions into a batch receipt', async () => {
  await send(async () => ({ taskId: '90' }))
  await send(async () => ({ taskId: '91' }), second)
  const dispatch = vi.fn(async () => receipt)
  expect(await video(batch, dispatch)).toEqual(unresolved)
  expect(await lookupOfficialVideoBatchReceipt(home, owner, batch)).toEqual({ state: 'unknown' })
  expect(dispatch).not.toHaveBeenCalled()
})

it('serializes conflicting video reservations and leaves unclaimed cards available', async () => {
  const dispatch = vi.fn(async () => ({ taskId: '42' }))
  const sets = [[request, second], [second, third], [second, request], [second]]
  const results = await Promise.all(sets.map(set => video(set, dispatch)))
  const winner = results.findIndex(result => !result.reused)
  expect(winner).toBeGreaterThanOrEqual(0)
  expect(dispatch).toHaveBeenCalledTimes(1)
  for (const [index, set] of sets.entries()) {
    const same = set.toSorted().join() === sets[winner]!.toSorted().join()
    const result = results[index]!
    if (same) expect(result.reused).toBe(index !== winner)
    else expect(result).toEqual(unresolved)
  }
  for (const card of [request, third]) {
    if (!sets[winner]!.includes(card)) expect(await lookupOfficialReceipt(home, owner, operation, card)).toBeUndefined()
  }
})

it('retains all unresolved cards after a disconnected batch, with the lock released before awaiting I/O', async () => {
  const dispatch = vi.fn(async () => {
    const peer = vi.fn(async () => ({ taskId: '11' }))
    expect(await video([third], peer)).toEqual({ state: 'acknowledged', receipt: { taskId: '11' }, reused: false })
    expect(await video([request], peer)).toEqual(unresolved)
    expect(peer).toHaveBeenCalledTimes(1)
    throw new Error('simulated disconnect')
  })
  expect(await video(batch, dispatch)).toEqual({ state: 'unknown', reused: false })
  vi.resetModules()
  const fresh = await import('../src/official-ledger.ts')
  for (const ids of [batch, [second], [request], [second, request]]) {
    expect(await fresh.dispatchOfficialVideoBatchOnce(home, owner, ids, stop.signal, dispatch)).toEqual(unresolved)
  }
  expect(await lookupOfficialVideoBatchReceipt(home, owner, [third])).toEqual({ state: 'acknowledged', receipt: { taskId: '11' } })
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it('rejects missing, duplicate, malformed or oversized video identity sets before claiming anything', async () => {
  const dispatch = vi.fn(async () => receipt)
  for (const ids of [[], [request, request.toUpperCase()], [request, '../'], Array.from({ length: 51 }, (_, i) => String(i).padStart(64, '0'))]) {
    await expect(video(ids, dispatch)).rejects.toMatchObject(rejected)
    await expect(lookupOfficialVideoBatchReceipt(home, owner, ids)).rejects.toMatchObject(rejected)
  }
  expect(dispatch).not.toHaveBeenCalled()
  expect(await readdir(home)).toEqual([])
})

it('accepts the full reviewed batch limit and stores all fifty IDs', async () => {
  const cards = Array.from({ length: 50 }, (_, index) => String(index + 1).padStart(40, '9'))
  const keys = cards.map(card => createHash('sha256').update(card).digest('hex'))
  const value = { taskId: '777', storyboardIds: cards }
  expect(await video(keys, async () => value)).toEqual({ state: 'acknowledged', receipt: value, reused: false })
  expect(await lookupOfficialVideoBatchReceipt(home, owner, keys.toReversed())).toEqual({ state: 'acknowledged', receipt: value })
})

it('keeps a mismatched video count unresolved even when the callback supplies a task ID', async () => {
  const dispatch = vi.fn(async () => receipt)
  expect(await video(batch, dispatch)).toEqual({ state: 'unknown', reused: false })
  expect(await video(batch, dispatch)).toEqual(unresolved)
  expect(await video([request], dispatch)).toEqual(unresolved)
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it('refuses a linked coordination file before opening the writer lock', async () => {
  const lock = createHash('sha256').update(JSON.stringify([owner, operation])).digest('hex') + '.lock'
  await mkdir(root, { mode: 0o700 })
  const target = join(base, 'foreign')
  await writeFile(target, '2147483647\n', { mode: 0o600 })
  await symlink(target, join(root, lock))
  const dispatch = vi.fn(async () => receipt)
  await expect(video(batch, dispatch)).rejects.toMatchObject(rejected)
  expect(dispatch).not.toHaveBeenCalled()
  expect((await lstat(join(root, lock))).isSymbolicLink()).toBe(true)
  expect(await readFile(target, 'utf8')).toBe('2147483647\n')
})

const payer = '5f'.repeat(32), replacement = '6e'.repeat(32)

it('requires the original access tag to reveal non-billable project IDs across key rotation', async () => {
  const name = 'create_workflow_project'
  const dispatch = vi.fn(async () => ({ projectId: '938' }))
  const args = [home, owner, name, request] as const
  const first = await dispatchOfficialOnce(...args, stop.signal, dispatch, payer)
  expect(first).toEqual({ state: 'acknowledged', receipt: { projectId: '938' }, reused: false })
  const path = await claim()
  const saved = await readFile(join(path, 'receipt.json'), 'utf8')
  for (const secret of [owner, request, payer, replacement]) {
    expect(saved).not.toContain(secret)
    expect(path).not.toContain(secret)
  }
  vi.resetModules()
  const fresh = await import('../src/official-ledger.ts')
  for (const tag of [undefined, replacement]) {
    expect(await fresh.lookupOfficialReceipt(...args, tag)).toEqual({ state: 'unknown' })
    expect(await fresh.dispatchOfficialOnce(...args, stop.signal, dispatch, tag)).toEqual(unresolved)
  }
  expect(await fresh.lookupOfficialReceipt(...args, payer.toUpperCase())).toEqual({ state: 'acknowledged', receipt: first.receipt })
  expect(await fresh.dispatchOfficialOnce(...args, stop.signal, dispatch, payer)).toEqual({ ...first, reused: true })
  expect(await claim()).toBe(path)
  expect(await readFile(join(path, 'receipt.json'), 'utf8')).toBe(saved)
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it('never adopts untagged evidence for a new access tag', async () => {
  const dispatch = vi.fn(async () => receipt)
  await send(dispatch)
  expect(await lookupOfficialReceipt(home, owner, operation, request, payer)).toEqual({ state: 'unknown' })
  expect(await dispatchOfficialVideoBatchOnce(home, owner, [request], stop.signal, dispatch, payer)).toEqual(unresolved)
  expect(await send(dispatch)).toEqual(replay)
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it('keeps changed access tags out of the video lock, individual claims and mixed batches', async () => {
  const dispatch = vi.fn(async () => ({ taskId: '987', storyboardIds: ['91', '92'] }))
  const first = await dispatchOfficialVideoBatchOnce(home, owner, batch, stop.signal, dispatch, payer)
  expect(first.state).toBe('acknowledged')
  vi.resetModules()
  const fresh = await import('../src/official-ledger.ts')
  for (const keys of [[second, request], [request], [third, request]]) {
    expect(await fresh.lookupOfficialVideoBatchReceipt(home, owner, keys, replacement)).toEqual({ state: 'unknown' })
    expect(await fresh.dispatchOfficialVideoBatchOnce(home, owner, keys, stop.signal, dispatch, replacement)).toEqual(unresolved)
  }
  expect(await fresh.lookupOfficialVideoBatchReceipt(home, owner, batch)).toEqual({ state: 'unknown' })
  expect(await fresh.lookupOfficialVideoBatchReceipt(home, owner, [third], replacement)).toBeUndefined()
  expect(await fresh.lookupOfficialVideoBatchReceipt(home, owner, [second, request], payer)).toEqual({ state: 'acknowledged', receipt: first.receipt })
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it('shares a single dispatch across competing access tags and hides the result from the other payer', async () => {
  const dispatch = vi.fn(async () => ({ taskId: '763' }))
  const tags = [payer, replacement]
  const outcomes = await Promise.all(tags.map(tag => dispatchOfficialVideoBatchOnce(home, owner, batch, stop.signal, dispatch, tag)))
  const winner = outcomes.findIndex(result => !result.reused)
  expect(winner).toBeGreaterThanOrEqual(0)
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(outcomes[1 - winner]).toEqual(unresolved)
  expect(await lookupOfficialVideoBatchReceipt(home, owner, batch, tags[winner])).toEqual({ state: 'acknowledged', receipt: { taskId: '763' } })
  expect(await lookupOfficialVideoBatchReceipt(home, owner, batch, tags[1 - winner])).toEqual({ state: 'unknown' })
})

it('keeps an unresolved request unavailable to every access tag', async () => {
  const dispatch = vi.fn(async () => { throw new Error('disconnected') })
  expect(await dispatchOfficialVideoBatchOnce(home, owner, batch, stop.signal, dispatch, payer)).toEqual({ state: 'unknown', reused: false })
  for (const tag of [undefined, payer, replacement]) {
    expect(await dispatchOfficialVideoBatchOnce(home, owner, batch, stop.signal, dispatch, tag)).toEqual(unresolved)
    expect(await lookupOfficialReceipt(home, owner, operation, request, tag)).toEqual({ state: 'unknown' })
  }
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it('rejects invalid access tags before reservation and refuses a modified receipt proof', async () => {
  const args = [home, owner, operation, request] as const
  const dispatch = vi.fn(async () => receipt)
  for (const tag of ['', 'h'.repeat(64), '0'.repeat(63), '0'.repeat(65)]) {
    await expect(lookupOfficialReceipt(...args, tag)).rejects.toMatchObject(rejected)
    await expect(dispatchOfficialOnce(...args, stop.signal, dispatch, tag)).rejects.toMatchObject(rejected)
    await expect(dispatchOfficialVideoBatchOnce(home, owner, batch, stop.signal, dispatch, tag)).rejects.toMatchObject(rejected)
  }
  expect(await readdir(home)).toEqual([])
  await dispatchOfficialOnce(...args, stop.signal, dispatch, payer)
  const path = join(await claim(), 'receipt.json')
  const text = await readFile(path, 'utf8')
  for (const proof of [0, 'malformed', replacement, undefined]) {
    await writeFile(path, JSON.stringify({ ...JSON.parse(text), proof }) + '\n')
    await expect(lookupOfficialReceipt(...args, payer)).rejects.toMatchObject(rejected)
    await expect(dispatchOfficialOnce(...args, stop.signal, dispatch, replacement)).rejects.toMatchObject(rejected)
  }
  expect(dispatch).toHaveBeenCalledTimes(1)
})
