/** Card ownership from saved receipts and the numbering a new plan takes. */
import { mkdir, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { packageCard, productionNumbering, productionOwnCards } from '../src/production-numbering.ts'
import { cleanup, tempDir } from './harness.ts'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(cleanup)) })

async function project(): Promise<{ root: string; folder: string }> {
  const root = await tempDir(); roots.push(root)
  const folder = join(root, '.muse', 'production')
  await mkdir(folder, { recursive: true })
  return { root, folder }
}

async function saved(folder: string, name: string, plan: unknown, receipts: unknown, at: number): Promise<void> {
  if (plan !== undefined) await writeFile(join(folder, `${name}.json`), typeof plan === 'string' ? plan : JSON.stringify(plan))
  await writeFile(join(folder, `${name}.receipts.json`), typeof receipts === 'string' ? receipts : JSON.stringify(receipts))
  await utimes(join(folder, `${name}.receipts.json`), at, at)
}

it('collects saved cards of one project episode and takes the latest applied plan numbering', async () => {
  const { root, folder } = await project()
  await saved(folder, 'old', { script_id: 7, episode: 3 }, { 1: { storyboard_id: 11, snapshot_sha256: 'a' } }, 1000)
  await saved(folder, 'new', { script_id: 7, episode: 3, numbering: { prefix: 'S03', start_index: 5, sort_offset: 9 } },
    { 1: { storyboard_id: 12, snapshot_sha256: 'b' } }, 2000)
  await saved(folder, 'older', { script_id: 7, episode: 3 }, { 1: { storyboard_id: 13, snapshot_sha256: 'c' } }, 500)
  await saved(folder, 'episode', { script_id: 7, episode: 4 }, { 1: { storyboard_id: 21, snapshot_sha256: 'd' } }, 3000)
  await saved(folder, 'project', { script_id: 8, episode: 3 }, { 1: { storyboard_id: 22, snapshot_sha256: 'e' } }, 3000)
  await saved(folder, 'orphan', undefined, { 1: { storyboard_id: 23, snapshot_sha256: 'f' } }, 3000)
  await saved(folder, 'damaged', '{', { 1: { storyboard_id: 24, snapshot_sha256: 'g' } }, 3000)
  await saved(folder, 'unsaved', { script_id: 7, episode: 3 }, {}, 3000)
  await saved(folder, 'unreadable', { script_id: 7, episode: 3 }, '[1]', 3000)
  await writeFile(join(folder, 'plain.json'), '{}')
  expect(await productionOwnCards(root, 7, 3)).toEqual({ cards: new Set([11, 12, 13]),
    numbering: { prefix: 'S03', start_index: 5, sort_offset: 9 } })
  expect(await productionOwnCards(root, 7, 9)).toEqual({ cards: new Set(), numbering: undefined })
})

it('reads a legacy applied plan as EP numbering from the first card', async () => {
  const { root, folder } = await project()
  await saved(folder, 'legacy', { script_id: 7, episode: 3 }, { 1: { storyboard_id: 11, snapshot_sha256: 'a' } }, 1000)
  expect((await productionOwnCards(root, 7, 3)).numbering).toEqual({ prefix: 'EP03', start_index: 1, sort_offset: 0 })
})

it('treats a project without saved plans as owning no cards and reports an unreadable plan folder', async () => {
  const root = await tempDir(); roots.push(root)
  expect(await productionOwnCards(root, 7, 3)).toEqual({ cards: new Set(), numbering: undefined })
  await mkdir(join(root, '.muse'))
  await writeFile(join(root, '.muse', 'production'), 'not a folder')
  await expect(productionOwnCards(root, 7, 3)).rejects.toMatchObject({ code: 'ENOTDIR' })
  const { root: other, folder } = await project()
  await mkdir(join(folder, 'folder.json'))
  await writeFile(join(folder, 'folder.receipts.json'), '{}')
  await expect(productionOwnCards(other, 7, 3)).rejects.toMatchObject({ code: 'EISDIR' })
})

it('continues after the other cards unless a choice or an earlier plan fixes the numbering', () => {
  const others = [{ storyboardName: 'EP02-P2', sortOrder: 4 }, { storyboardName: 'EP02-Px', sortOrder: 1.5 },
    { storyboardName: 12 }, { storyboardName: 'S02-P9', sortOrder: 2 }]
  const base = { episode: 2, others, namePrefix: undefined, startIndex: undefined, previous: undefined }
  expect(productionNumbering(base)).toEqual({ prefix: 'EP02', start_index: 3, sort_offset: 5 })
  expect(productionNumbering({ ...base, namePrefix: 'S02' })).toEqual({ prefix: 'S02', start_index: 10, sort_offset: 9 })
  expect(productionNumbering({ ...base, startIndex: 1 })).toEqual({ prefix: 'EP02', start_index: 1, sort_offset: 5 })
  const previous = { prefix: 'K', start_index: 7, sort_offset: 1 }
  expect(productionNumbering({ ...base, previous })).toBe(previous)
  expect(productionNumbering({ ...base, previous, startIndex: 2 })).toEqual({ prefix: 'K', start_index: 2, sort_offset: 5 })
  expect(productionNumbering({ ...base, others: [] })).toEqual({ prefix: 'EP02', start_index: 1, sort_offset: 0 })
  expect(packageCard({ prefix: 'EP02', start_index: 3, sort_offset: 5 }, 2)).toEqual({ name: 'EP02-P4', sort_order: 6 })
})
