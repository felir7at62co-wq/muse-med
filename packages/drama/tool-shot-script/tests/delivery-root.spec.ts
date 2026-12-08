/** Project discovery stops at the filesystem root without reading unrelated parent paths. */
import { readFile } from 'node:fs/promises'
import { join, parse } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { readProjectDelivery } from '../src/delivery.ts'

vi.mock('node:fs/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
  readFile: vi.fn().mockRejectedValue(Object.assign(new Error('no project config'), { code: 'ENOENT' })),
}))

beforeEach(() => { vi.mocked(readFile).mockClear() })

it('ends config discovery at the filesystem root when no project declares requirements', async () => {
  const filesystemRoot = parse(process.cwd()).root
  expect(await readProjectDelivery(join(filesystemRoot, 'unconfigured-shot.txt'))).toBeUndefined()
  expect(readFile).toHaveBeenCalledExactlyOnceWith(join(filesystemRoot, 'project_config.json'), 'utf8')
})

it('stops at the configured search distance before reaching an unrelated ancestor', async () => {
  const ancestor = join(parse(process.cwd()).root, 'unrelated-project')
  const searched = ['season', 'block', 'chapter', 'episode', 'shot']
  const script = join(ancestor, ...searched, 'shot.txt')
  expect(await readProjectDelivery(script)).toBeUndefined()
  expect(vi.mocked(readFile).mock.calls.map(([path]) => path)).toEqual(searched.map((_, index) =>
    join(ancestor, ...searched.slice(0, searched.length - index), 'project_config.json')))
})
